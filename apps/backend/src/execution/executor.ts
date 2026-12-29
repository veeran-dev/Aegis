import type { Bus } from '../bus/bus';
import type { Cancel, Clock } from '../clock/clock';
import {
  executionConfig,
  marketProtectionValue,
  type ExecutionConfig,
} from '../config/execution';
import { rules, type RulesConfig } from '../config/rules';
import type { AppLogger } from '../logger/appLogger';
import { istDate } from '../clock/ist';
import type { CostRates } from '../config/costs';
import { ratesFor } from '../shared/charges';
import { directionOf } from '../shared/direction';
import { roundToTick } from '../signal-engine/tick';
import type { AlertLevel } from '../types/core';
import type { IndicatorSnapshot } from '../types/indicators';
import type { NewsScore } from '../types/news';
import type {
  ExitReason,
  Order,
  OrderKind,
  OrderStatus,
  OrderType,
  Position,
} from '../types/order';
import type { RiskDecision } from '../types/risk';
import type { Signal } from '../types/signal';
import type { NormalizedTick } from '../types/tick';
import { isTerminal, type BrokerOrder } from './broker';
import type { OrderGateway } from './orderGateway';
import {
  buildTag,
  exitReason,
  EXIT_REASON_CODES,
  parseTag,
  shortId,
  type TagKind,
} from './orderTag';
import {
  newPosition,
  pnlOf,
  step,
  type PositionAction,
  type PositionCtx,
  type PositionEvent,
} from './positionMachine';
import { levelsAhead } from '../shared/levelsAhead';
import { volumeRatio } from '../signal-engine/volumeRatio';
import type { LevelsSnapshot } from '../types/levels';
import { hasFixedExits } from '../shared/exitPlan';
import { planReconcile } from './reconcile';

export interface TickSizeSource {
  tickSize(symbol: string): number;
}

/** Positions saved by a previous run, for recovery after a restart. */
export interface OpenPositionReader {
  loadOpen(): Promise<Position[]>;
}

export interface SignalTagStore {
  loadTags(): Promise<Array<{ signalId: string; shortId: string }>>;
  reserveTag(signalId: string, shortId: string): Promise<void>;
}

export interface ExecutorDeps {
  clock: Clock;
  /** Bus handle scoped to `execution`. */
  bus: Bus;
  gateway: OrderGateway;
  tickSizes: TickSizeSource;
  logger: AppLogger;
  newId: () => string;
  config?: ExecutionConfig;
  /** Exit rules (targets, trailing); defaults to config/rules.ts. */
  rulesConfig?: RulesConfig;
  recovery?: OpenPositionReader;
  tagStore?: SignalTagStore;
}

interface Managed {
  ctx: PositionCtx;
  positionId: string;
  openedAt: Date | undefined;
  closedAt: Date | undefined;
  /** Filled quantity and average price already applied, per order tag. */
  seen: Map<string, { filled: number; avg: number }>;
  exitReasons: Map<string, ExitReason>;
  orders: Map<string, Order>;
  /** The stop is being cancelled or resized by us; do not re-protect on that. */
  stopBusy: boolean;
  expiry: Cancel | undefined;
  validUntil: Date;
}

const entryTag = (signalId: string) => buildTag(shortId(signalId), 'E');
const stopTag = (signalId: string) => buildTag(shortId(signalId), 'S');
const exitTag = (signalId: string, reason: ExitReason) =>
  buildTag(
    shortId(signalId),
    reason === 'T1' || reason === 'TARGET' ? 'T' : 'X',
    EXIT_REASON_CODES[reason],
  );
const matchesEntry = (tag: string, signalId: string) =>
  tag === entryTag(signalId) || tag === `${signalId}:ENTRY`;
const matchesStop = (tag: string, signalId: string) =>
  tag === stopTag(signalId) || tag === `${signalId}:STOP`;

/**
 * Execution and position monitor. It turns `risk.approved` signals into broker
 * orders, keeps every position protected by a broker-side stop, manages exits
 * through the pure position state machine, and keeps its view in sync with the
 * broker.
 *
 * Only an approved decision (with matching correlation id) can open a
 * position. Broker calls are awaited on one serial queue through the rate
 * limited `OrderGateway`; broker order updates are treated as hints and the
 * order book is re-read for the truth.
 */
export class Executor {
  private readonly config: ExecutionConfig;
  private readonly rules: RulesConfig;
  private readonly marketProtection: number;
  private readonly positions = new Map<string, Managed>();
  private readonly signalIds = new Map<string, string>();
  private readonly manualAlerted = new Set<string>();
  private readonly recent = new Map<string, IndicatorSnapshot[]>();
  private readonly zones = new Map<string, number[]>();
  private readonly levels = new Map<string, LevelsSnapshot>();
  private chain: Promise<void> = Promise.resolve();
  private killSwitch = false;
  private closedRealized = 0;
  private lastPnl?: { realized: number; unrealized: number };
  private lastPnlAt = Number.NEGATIVE_INFINITY;
  private stopReconcile: Cancel | undefined;
  private started = false;
  private tradeDate = '';
  private feed: string | undefined;

  constructor(private readonly deps: ExecutorDeps) {
    this.config = deps.config ?? executionConfig;
    this.rules = deps.rulesConfig ?? rules;
    this.marketProtection = marketProtectionValue(this.config.marketProtection);
  }

  /** Starts a trading day; safe to call again after `stop()`. */
  start(): void {
    this.startNewDay();
    this.stopReconcile ??= this.deps.clock.every(
      this.config.reconcileIntervalMs,
      () => this.reconcileSoon(),
    );
    if (this.started) return;
    this.started = true;
    const { bus, gateway } = this.deps;
    gateway.onOrderUpdate((update) =>
      this.enqueue(() => this.refreshOrder(update)),
    );
    bus.on('risk.approved', (e) =>
      this.onApproved(e.payload.signal, e.payload.decision, e.correlationId),
    );
    bus.on('tick', (e) => this.onTick(e.payload));
    bus.on('indicators.updated', (e) => this.onIndicators(e.payload));
    bus.on('news.scored', (e) => this.onNews(e.payload));
    bus.on('levels.ready', (e) => this.onLevels(e.payload));
    bus.on('levels.updated', (e) => this.onLevels(e.payload));
    bus.on('killswitch.tripped', () => this.onKillSwitch());
    bus.on('feed.health', (e) => {
      if (this.feed === 'DOWN' && e.payload.state !== 'DOWN')
        this.reconcileSoon();
      this.feed = e.payload.state;
    });
  }

  /**
   * Clears yesterday's P&L, kill switch and closed trades when the process
   * kept running overnight. A position that is still open stays managed.
   */
  private startNewDay(): void {
    const today = istDate(this.deps.clock.now());
    if (today === this.tradeDate) return;
    this.tradeDate = today;
    this.killSwitch = false;
    this.closedRealized = 0;
    this.lastPnl = undefined;
    this.lastPnlAt = Number.NEGATIVE_INFINITY;
    this.recent.clear();
    for (const [signalId, managed] of this.positions) {
      if (managed.ctx.state === 'CLOSED') this.positions.delete(signalId);
    }
  }

  stop(): void {
    this.stopReconcile?.();
    this.stopReconcile = undefined;
    for (const managed of this.positions.values()) managed.expiry?.();
  }

  /** Resolves when all broker work queued so far has finished. */
  async settle(): Promise<void> {
    let seen: Promise<void>;
    do {
      seen = this.chain;
      await seen;
    } while (seen !== this.chain);
  }

  /** Current state of a signal's position (for health checks and tests). */
  stateOf(signalId: string): PositionCtx | undefined {
    return this.positions.get(signalId)?.ctx;
  }

  /** Symbols with an open position (they keep being streamed and managed). */
  openSymbols(): string[] {
    return [
      ...new Set(
        [...this.positions.values()]
          .filter((m) => isOpen(m.ctx))
          .map((m) => m.ctx.symbol),
      ),
    ];
  }

  openPositionCount(): number {
    return [...this.positions.values()].filter((m) => isOpen(m.ctx)).length;
  }

  /**
   * 15:15: cancel working entries and exit every open position at market.
   * Flatness is verified `flatDeadlineMinutes` later (alert if not flat).
   */
  squareOffAll(): Promise<void> {
    for (const managed of this.positions.values()) {
      this.apply(managed, { type: 'SQUARE_OFF' });
    }
    this.deps.clock.after(this.config.flatDeadlineMinutes * 60_000, () =>
      this.enqueue(() => this.verifyFlat()),
    );
    return this.settle();
  }

  /** Restores open positions after a restart using the broker as the truth. */
  async recover(): Promise<void> {
    for (const mapping of (await this.deps.tagStore?.loadTags()) ?? []) {
      if (mapping.shortId !== shortId(mapping.signalId))
        throw new Error(
          `Invalid stored order tag for signal ${mapping.signalId}`,
        );
      this.rememberTag(mapping.signalId);
    }
    const reader = this.deps.recovery;
    if (!reader) return;
    const saved = await reader.loadOpen();
    const broker = await this.deps.gateway.positions();
    const orders = await this.deps.gateway.orders();
    for (const position of saved) {
      await this.reserveTag(position.signalId);
      if (position.state === 'ENTRY_PENDING') {
        await this.cancelStaleEntry(position);
        continue;
      }
      const netQty = Math.abs(
        broker.find((b) => b.symbol === position.symbol)?.netQty ?? 0,
      );
      if (netQty === 0) {
        this.alert(
          'warn',
          `Position ${position.symbol} was closed while Execution was offline`,
        );
        this.deps.bus.emit(
          'position.closed',
          { ...position, state: 'CLOSED', closedAt: this.deps.clock.now() },
          { correlationId: position.signalId },
        );
        continue;
      }
      const managed = this.restore(position, netQty);
      this.positions.set(position.signalId, managed);
      for (const order of orders) {
        if (this.resolveTag(order.tag)?.signalId === position.signalId) {
          managed.seen.set(order.tag, {
            filled: order.filledQty,
            avg: order.avgPrice ?? 0,
          });
        }
      }
      await this.ensureStop(managed);
    }
  }

  private rememberTag(signalId: string): void {
    const id = shortId(signalId);
    const existing = this.signalIds.get(id);
    if (existing && existing !== signalId)
      throw new Error(`Order tag collision for ${signalId} and ${existing}`);
    this.signalIds.set(id, signalId);
  }

  private async reserveTag(signalId: string): Promise<void> {
    this.rememberTag(signalId);
    await this.deps.tagStore?.reserveTag(signalId, shortId(signalId));
  }

  private resolveTag(
    tag: string,
  ): { signalId: string; kind: TagKind; reason?: ExitReason } | undefined {
    const parsed = parseTag(tag);
    if (parsed) {
      const signalId = this.signalIds.get(parsed.shortId);
      return signalId
        ? { signalId, kind: parsed.kind, reason: exitReason(parsed.reasonCode) }
        : undefined;
    }
    for (const signalId of this.positions.keys()) {
      if (tag === `${signalId}:ENTRY`) return { signalId, kind: 'E' };
      if (tag === `${signalId}:STOP`) return { signalId, kind: 'S' };
      const prefix = `${signalId}:EXIT:`;
      if (tag.startsWith(prefix)) {
        const reason = Object.entries(EXIT_REASON_CODES).find(
          ([name]) => name === tag.slice(prefix.length),
        )?.[0];
        if (reason) {
          const decoded = exitReason(EXIT_REASON_CODES[reason as ExitReason]);
          return { signalId, kind: 'X', reason: decoded };
        }
      }
    }
    return undefined;
  }

  // ---- event handlers -----------------------------------------------------

  private onApproved(
    signal: Signal,
    decision: RiskDecision,
    correlationId: string | undefined,
  ): void {
    const valid =
      decision.approved &&
      decision.quantity > 0 &&
      decision.signalId === signal.id &&
      correlationId === signal.id;
    if (!valid) {
      this.alert(
        'critical',
        `Ignored risk.approved for ${signal.id}: not an approved decision with a matching correlation id`,
      );
      return;
    }
    if (this.killSwitch) {
      this.alert(
        'warn',
        `Kill switch is on; not placing the entry for ${signal.id}`,
      );
      this.deps.bus.emit('signal.expired', {
        signalId: signal.id,
        reason: 'kill switch',
      });
      return;
    }
    if (this.positions.has(signal.id)) return;

    const managed: Managed = {
      ctx: newPosition(
        signal,
        decision.quantity,
        this.deps.tickSizes.tickSize(signal.symbol),
        ratesFor(istDate(this.deps.clock.now())),
      ),
      positionId: this.deps.newId(),
      openedAt: undefined,
      closedAt: undefined,
      seen: new Map(),
      exitReasons: new Map(),
      orders: new Map(),
      stopBusy: false,
      expiry: undefined,
      validUntil: signal.validUntil,
    };
    this.positions.set(signal.id, managed);
    this.deps.logger.info('Entry requested', {
      correlationId: signal.id,
      symbol: signal.symbol,
      side: signal.side,
      entryType: signal.entryType,
      entry: signal.entry,
      stopLoss: signal.stopLoss,
      quantity: decision.quantity,
      validUntil: signal.validUntil.toISOString(),
    });
    this.enqueue(() => this.placeEntry(managed, signal));
  }

  private onTick(tick: NormalizedTick): void {
    for (const managed of this.positions.values()) {
      if (managed.ctx.symbol === tick.symbol) {
        this.apply(managed, { type: 'TICK', price: tick.price });
      }
    }
    this.emitPnl(false);
  }

  private onIndicators(snapshot: IndicatorSnapshot): void {
    if (snapshot.timeframe !== '5m' || snapshot.dirty) return;
    const recent = [
      ...(this.recent.get(snapshot.symbol) ?? []),
      snapshot,
    ].slice(-this.rules.manage.trailCandles);
    this.recent.set(snapshot.symbol, recent);
    for (const managed of this.positions.values()) {
      if (managed.ctx.symbol !== snapshot.symbol || !isOpen(managed.ctx))
        continue;
      this.apply(managed, {
        type: 'CANDLE',
        candle: {
          close: snapshot.close,
          high: snapshot.high,
          low: snapshot.low,
          vwap: snapshot.vwap,
          ema9: snapshot.ema9,
          atr5: snapshot.atr14,
          recentLows: recent.map((s) => s.low),
          recentHighs: recent.map((s) => s.high),
          zones: this.zones.get(snapshot.symbol) ?? [],
          open: snapshot.open,
          volRatio: volumeRatio(snapshot, this.rules).value,
          levels: this.levelsFor(managed.ctx),
        },
      });
    }
  }

  private onNews(score: NewsScore): void {
    if (score.impact !== 'HIGH') return;
    for (const managed of this.positions.values()) {
      if (managed.ctx.symbol === score.symbol) {
        this.apply(managed, { type: 'NEWS', sentiment: score.sentiment });
      }
    }
  }

  /** Whether price levels (used by the stall-at-level exit) are known for `symbol`. */
  hasLevels(symbol: string): boolean {
    return this.zones.has(symbol);
  }

  private onLevels(list: readonly LevelsSnapshot[]): void {
    for (const levels of list) {
      this.zones.set(levels.symbol, levels.zones);
      this.levels.set(levels.symbol, levels);
    }
  }

  /** Prices of the levels ahead of the entry, nearest first (`nextLevel`). */
  private levelsFor(ctx: PositionCtx): number[] {
    const levels = this.levels.get(ctx.symbol);
    if (!levels || !this.rules.nextLevel.enabled) return [];
    const dir = directionOf(ctx.side);
    return levelsAhead(dir, ctx.entryPrice, levels, this.rules).map(
      (level) => level.price,
    );
  }

  private onKillSwitch(): void {
    this.killSwitch = true;
    for (const managed of this.positions.values()) {
      this.apply(managed, { type: 'KILL_SWITCH' });
    }
  }

  // ---- state machine bridge -------------------------------------------------

  /** Runs the machine, publishes lifecycle events, queues the broker actions. */
  private apply(managed: Managed, event: PositionEvent): void {
    const before = managed.ctx;
    const { ctx, actions } = step(before, event, this.rules);
    managed.ctx = ctx;
    if (actions.length > 0 || before.state !== ctx.state) {
      this.deps.logger.debug('Position machine step', {
        correlationId: ctx.signalId,
        symbol: ctx.symbol,
        event: event.type,
        from: before.state,
        to: ctx.state,
        stop: ctx.stop,
        openQty: ctx.openQty,
        actions: actions.map((a) => a.type),
      });
    }
    this.publishLifecycle(managed, before);
    if (actions.length > 0) this.enqueue(() => this.perform(managed, actions));
  }

  private publishLifecycle(managed: Managed, before: PositionCtx): void {
    const after = managed.ctx;
    const { bus, clock } = this.deps;
    const correlationId = after.signalId;

    const log = (message: string) =>
      this.deps.logger.info(message, {
        correlationId,
        symbol: after.symbol,
        side: after.side,
        state: after.state,
        openQty: after.openQty,
        stop: after.stop,
        realizedPnl: after.realizedPnl,
      });
    if (before.state === 'ENTRY_PENDING' && after.state === 'OPEN_FULL') {
      log('Position opened');
      managed.openedAt = clock.now();
      bus.emit('position.opened', this.toPosition(managed), { correlationId });
      return;
    }
    if (before.state === 'ENTRY_PENDING' && after.state === 'CANCELLED') {
      log('Entry ended without a fill');
      managed.expiry?.();
      bus.emit('signal.expired', {
        signalId: after.signalId,
        reason: 'entry order ended without a fill',
      });
      this.positions.delete(after.signalId);
      return;
    }
    if (before.state !== 'CLOSED' && after.state === 'CLOSED') {
      log('Position closed');
      managed.closedAt = clock.now();
      managed.expiry?.();
      this.closedRealized += after.realizedPnl;
      bus.emit('position.closed', this.toPosition(managed), { correlationId });
      this.emitPnl(true);
      this.enqueue(() => this.cleanupOrders(managed));
      return;
    }
    if (
      isOpen(after) &&
      (before.stop !== after.stop ||
        before.t2 !== after.t2 ||
        before.openQty !== after.openQty ||
        before.state !== after.state)
    ) {
      log(
        before.stop !== after.stop
          ? 'Position stop moved'
          : before.openQty !== after.openQty
          ? 'Position partially exited'
          : 'Position state changed',
      );
      bus.emit('position.updated', this.toPosition(managed), { correlationId });
    }
  }

  private toPosition(managed: Managed): Position {
    const { ctx } = managed;
    return {
      id: managed.positionId,
      signalId: ctx.signalId,
      symbol: ctx.symbol,
      side: ctx.side,
      state: ctx.state,
      quantity: ctx.entryQty,
      entryPrice: ctx.entryPrice,
      stopLoss: ctx.stop,
      t1: ctx.t1,
      t2: ctx.t2,
      realizedPnl: ctx.realizedPnl,
      openedAt: managed.openedAt ?? this.deps.clock.now(),
      ...(ctx.exitPrice !== undefined ? { exitPrice: ctx.exitPrice } : {}),
      ...(ctx.exitReason ? { exitReason: ctx.exitReason } : {}),
      ...(managed.closedAt ? { closedAt: managed.closedAt } : {}),
    };
  }

  // ---- broker actions ---------------------------------------------------------

  private enqueue(work: () => Promise<void>): Promise<void> {
    const run = this.chain.then(work).catch((error: unknown) => {
      const reason = describe(error);
      this.deps.logger.error('Execution task failed', { reason });
      this.alert('error', `Execution task failed: ${reason}`);
    });
    this.chain = run;
    return run;
  }

  private async placeEntry(managed: Managed, signal: Signal): Promise<void> {
    const { ctx } = managed;
    const dir = directionOf(ctx.side);
    const tick = ctx.tickSize;
    const protection = this.config.entryProtectionPct;
    const stopLimit = roundToTick(
      dir.shift(signal.entry, signal.entry * protection),
      tick,
    );
    const type: OrderType = signal.entryType === 'STOP' ? 'SL' : 'LIMIT';
    const tag = entryTag(ctx.signalId);
    try {
      await this.reserveTag(ctx.signalId);
      const legacy = (await this.deps.gateway.orders()).find(
        (order) =>
          order.tag === `${ctx.signalId}:ENTRY` &&
          order.status !== 'REJECTED' &&
          order.status !== 'CANCELLED',
      );
      const order =
        legacy ??
        (await this.deps.gateway.ensureOrder({
          symbol: ctx.symbol,
          side: ctx.side,
          quantity: ctx.plannedQty,
          orderType: type,
          price: type === 'SL' ? stopLimit : signal.entry,
          ...(type === 'SL' ? { triggerPrice: signal.entry } : {}),
          tag,
        }));
      this.recordOrder(managed, order, 'ENTRY');
      const wait = Math.max(
        0,
        managed.validUntil.getTime() - this.deps.clock.now().getTime(),
      );
      managed.expiry = this.deps.clock.after(wait, () =>
        this.enqueue(() => this.cancelEntryOrder(managed)),
      );
      await this.applyTruth(order);
    } catch (error) {
      this.deps.logger.error('Entry order could not be placed', {
        correlationId: ctx.signalId,
        reason: describe(error),
      });
      this.emitRejected(managed, 'ENTRY', type, error);
      this.apply(managed, { type: 'ENTRY_CLOSED' });
    }
  }

  private async perform(
    managed: Managed,
    actions: PositionAction[],
  ): Promise<void> {
    for (const action of actions) {
      switch (action.type) {
        case 'PLACE_STOP':
          await this.placeStop(managed, action.qty, action.trigger);
          break;
        case 'MODIFY_STOP':
          await this.modifyStop(managed, action.qty, action.trigger);
          break;
        case 'EXIT':
          await this.exitPosition(managed, action.qty, action.reason);
          break;
        case 'CANCEL_ENTRY':
          await this.cancelEntryOrder(managed);
          break;
      }
    }
  }

  private stopRequest(managed: Managed, qty: number, trigger: number) {
    const { ctx } = managed;
    return {
      symbol: ctx.symbol,
      side:
        directionOf(ctx.side).sign === 1 ? ('SELL' as const) : ('BUY' as const),
      quantity: qty,
      orderType: 'SL-M' as const,
      marketProtection: this.marketProtection,
      triggerPrice: trigger,
      tag: stopTag(ctx.signalId),
    };
  }

  private async placeStop(
    managed: Managed,
    qty: number,
    trigger: number,
  ): Promise<void> {
    try {
      const order = await this.deps.gateway.ensureOrderWithRetry(
        this.stopRequest(managed, qty, trigger),
      );
      this.recordOrder(managed, order, 'STOP');
      await this.applyTruth(order);
    } catch (error) {
      this.alert(
        'critical',
        `Protective stop for ${managed.ctx.symbol} failed (${describe(
          error,
        )}); closing the position at market`,
      );
      this.apply(managed, { type: 'STOP_FAILED' });
    }
  }

  private async modifyStop(
    managed: Managed,
    qty: number,
    trigger: number,
  ): Promise<void> {
    const live = (await this.deps.gateway.orders()).find(
      (o) => matchesStop(o.tag, managed.ctx.signalId) && !isTerminal(o.status),
    );
    if (!live) {
      if (isOpen(managed.ctx)) await this.placeStop(managed, qty, trigger);
      return;
    }
    try {
      await this.deps.gateway.modify(live.brokerOrderId, {
        quantity: qty,
        triggerPrice: trigger,
        marketProtection: this.marketProtection,
      });
    } catch (error) {
      this.deps.logger.warn(
        'Stop modification failed; re-reading the order book',
        { reason: describe(error) },
      );
      await this.syncTag(live.tag);
      if (isOpen(managed.ctx)) await this.ensureStop(managed);
    }
  }

  /** Places the protective stop if the book has none for an open position. */
  private async ensureStop(managed: Managed): Promise<void> {
    if (!isOpen(managed.ctx) || managed.ctx.exiting) return;
    const live = (await this.deps.gateway.orders()).find(
      (o) => matchesStop(o.tag, managed.ctx.signalId) && !isTerminal(o.status),
    );
    if (!live)
      await this.placeStop(managed, managed.ctx.openQty, managed.ctx.stop);
  }

  private async exitPosition(
    managed: Managed,
    qty: number,
    reason: ExitReason,
  ): Promise<void> {
    const { ctx } = managed;
    const full = qty >= ctx.openQty;
    const stop = (await this.deps.gateway.orders()).find(
      (o) => matchesStop(o.tag, ctx.signalId) && !isTerminal(o.status),
    );

    managed.stopBusy = true;
    try {
      if (stop) {
        try {
          if (full) await this.deps.gateway.cancel(stop.brokerOrderId);
          else
            await this.deps.gateway.modify(stop.brokerOrderId, {
              quantity: ctx.openQty - qty,
              marketProtection: this.marketProtection,
            });
        } catch (error) {
          // The stop may just have filled: the book tells.
          await this.syncTag(stop.tag);
          if (!isOpen(managed.ctx)) return;
          throw error;
        }
        await this.syncTag(stop.tag);
        if (!isOpen(managed.ctx)) return;
      }
      const retries = this.config.stopPlacement.retries;
      let placed = false;
      for (let attempt = 0; attempt <= retries && !placed; attempt += 1) {
        try {
          const request = {
            symbol: ctx.symbol,
            side:
              directionOf(ctx.side).sign === 1
                ? ('SELL' as const)
                : ('BUY' as const),
            quantity: Math.min(qty, managed.ctx.openQty),
            orderType: 'MARKET' as const,
            marketProtection: this.marketProtection,
            tag: exitTag(ctx.signalId, reason),
          };
          managed.exitReasons.set(request.tag, reason);
          const order = await this.deps.gateway.ensureOrder(request);
          if (order.status === 'REJECTED' || order.status === 'CANCELLED') {
            throw new Error(
              `exit order ${order.brokerOrderId} ${order.status}: ${
                order.reason ?? 'no reason'
              }`,
            );
          }
          placed = true;
          await this.applyTruth(order);
        } catch (error) {
          this.deps.logger.warn('Exit order failed', {
            reason: describe(error),
            attempt,
          });
        }
      }
      if (!placed)
        throw new Error(`exit order for ${ctx.symbol} could not be placed`);
    } catch (error) {
      this.alert(
        'critical',
        `Exit (${reason}) for ${ctx.symbol} failed: ${describe(
          error,
        )}; re-protecting the position`,
      );
      this.apply(managed, { type: 'EXIT_FAILED', reason });
      await this.restoreStop(managed);
    } finally {
      managed.stopBusy = false;
    }
  }

  private async restoreStop(managed: Managed): Promise<void> {
    if (!isOpen(managed.ctx)) return;
    const live = (await this.deps.gateway.orders()).find(
      (o) => matchesStop(o.tag, managed.ctx.signalId) && !isTerminal(o.status),
    );
    if (live) {
      await this.deps.gateway
        .modify(live.brokerOrderId, {
          quantity: managed.ctx.openQty,
          triggerPrice: managed.ctx.stop,
          marketProtection: this.marketProtection,
        })
        .catch((e: unknown) =>
          this.alert('critical', `Could not restore the stop: ${describe(e)}`),
        );
    } else {
      await this.placeStop(managed, managed.ctx.openQty, managed.ctx.stop);
    }
  }

  private async cancelEntryOrder(managed: Managed): Promise<void> {
    const live = (await this.deps.gateway.orders()).find(
      (o) => matchesEntry(o.tag, managed.ctx.signalId) && !isTerminal(o.status),
    );
    if (!live) return;
    try {
      await this.deps.gateway.cancel(live.brokerOrderId);
    } catch (error) {
      this.deps.logger.warn('Entry cancel failed; re-reading the order book', {
        reason: describe(error),
      });
      await this.syncTag(live.tag);
    }
  }

  private async cancelStaleEntry(position: Position): Promise<void> {
    const orders = await this.deps.gateway.orders();
    const live = orders.find(
      (o) => matchesEntry(o.tag, position.signalId) && !isTerminal(o.status),
    );
    if (live) await this.deps.gateway.cancel(live.brokerOrderId);
    this.alert(
      'warn',
      `Cancelled an entry left over from a previous run for ${position.symbol}`,
    );
    this.deps.bus.emit('signal.expired', {
      signalId: position.signalId,
      reason: 'cancelled on restart',
    });
  }

  /** After a position closes, leave nothing live at the broker for it. */
  private async cleanupOrders(managed: Managed): Promise<void> {
    for (const order of await this.deps.gateway.orders()) {
      if (
        this.resolveTag(order.tag)?.signalId === managed.ctx.signalId &&
        !isTerminal(order.status)
      ) {
        await this.deps.gateway
          .cancel(order.brokerOrderId)
          .catch(() => undefined);
      }
    }
    this.positions.delete(managed.ctx.signalId);
  }

  // ---- order truth -------------------------------------------------------------

  /** A broker update is a hint: re-read the order book and apply what it says. */
  private async refreshOrder(update: BrokerOrder): Promise<void> {
    const parsed = this.resolveTag(update.tag);
    if (!parsed || !this.positions.has(parsed.signalId)) return;
    await this.syncTag(update.tag);
  }

  private async syncTag(tag: string): Promise<void> {
    // The latest order with this tag (a failed stop may have been re-placed).
    const matching = (await this.deps.gateway.orders()).filter(
      (o) => o.tag === tag,
    );
    const order = matching[matching.length - 1];
    if (order) await this.applyTruth(order);
  }

  private async applyTruth(order: BrokerOrder): Promise<void> {
    const parsed = this.resolveTag(order.tag);
    const managed = parsed ? this.positions.get(parsed.signalId) : undefined;
    if (!parsed || !managed) return;

    const kind =
      parsed.kind === 'E' ? 'ENTRY' : parsed.kind === 'S' ? 'STOP' : 'EXIT';
    const previousReason = managed.orders.get(order.tag)?.reason;
    this.recordOrder(
      managed,
      order,
      kind === 'EXIT'
        ? (managed.exitReasons.get(order.tag) ?? parsed.reason) === 'T1' ||
          (managed.exitReasons.get(order.tag) ?? parsed.reason) === 'TARGET'
          ? 'TARGET'
          : 'SQUARE_OFF'
        : kind,
    );

    const seen = managed.seen.get(order.tag) ?? { filled: 0, avg: 0 };
    const delta = order.filledQty - seen.filled;
    const price =
      delta > 0
        ? ((order.avgPrice ?? 0) * order.filledQty - seen.avg * seen.filled) /
          delta
        : 0;
    if (delta > 0)
      managed.seen.set(order.tag, {
        filled: order.filledQty,
        avg: order.avgPrice ?? 0,
      });

    if (kind === 'ENTRY') {
      if (delta > 0)
        this.apply(managed, { type: 'ENTRY_FILL', qty: delta, price });
      if (isTerminal(order.status) && managed.ctx.entryWorking) {
        this.apply(managed, { type: 'ENTRY_CLOSED' });
      }
    } else if (kind === 'STOP') {
      if (delta > 0)
        this.apply(managed, { type: 'STOP_FILLED', qty: delta, price });
      if (
        order.reason === 'MARKET_PROTECTION' &&
        !isTerminal(order.status) &&
        isOpen(managed.ctx) &&
        !managed.ctx.exiting &&
        !managed.stopBusy
      ) {
        this.alert(
          'error',
          `Protective stop for ${managed.ctx.symbol} cannot fill within market protection; closing at market`,
        );
        this.apply(managed, { type: 'STOP_FAILED' });
      } else if (
        delta === 0 &&
        isTerminal(order.status) &&
        order.status !== 'COMPLETE' &&
        !managed.stopBusy &&
        isOpen(managed.ctx) &&
        !managed.ctx.exiting
      ) {
        await this.placeStop(managed, managed.ctx.openQty, managed.ctx.stop);
      }
    } else if (delta > 0) {
      const reason =
        managed.exitReasons.get(order.tag) ??
        parsed.reason ??
        managed.ctx.exiting ??
        'SQUARE_OFF';
      this.apply(managed, { type: 'EXIT_FILL', qty: delta, price, reason });
    }
    if (
      kind === 'EXIT' &&
      order.reason === 'MARKET_PROTECTION' &&
      previousReason !== order.reason &&
      isOpen(managed.ctx)
    ) {
      this.alert(
        'critical',
        `Market exit for ${managed.ctx.symbol} cannot fill within market protection`,
      );
    }
  }

  private recordOrder(
    managed: Managed,
    broker: BrokerOrder,
    kind: OrderKind,
  ): void {
    const previous = managed.orders.get(broker.tag);
    const status: OrderStatus = broker.status;
    if (
      previous &&
      previous.status === status &&
      previous.filledQty === broker.filledQty &&
      previous.reason === broker.reason &&
      previous.triggerPrice === broker.triggerPrice &&
      previous.quantity === broker.quantity
    ) {
      return;
    }
    const order: Order = {
      id: previous?.id ?? this.deps.newId(),
      signalId: managed.ctx.signalId,
      brokerOrderId: broker.brokerOrderId,
      symbol: broker.symbol,
      side: broker.side,
      kind,
      orderType: broker.orderType,
      quantity: broker.quantity,
      status,
      ...(broker.reason !== undefined ? { reason: broker.reason } : {}),
      filledQty: broker.filledQty,
      createdAt: previous?.createdAt ?? broker.updatedAt,
      updatedAt: broker.updatedAt,
      ...(broker.price !== undefined ? { price: broker.price } : {}),
      ...(broker.triggerPrice !== undefined
        ? { triggerPrice: broker.triggerPrice }
        : {}),
      ...(broker.avgPrice !== undefined ? { avgPrice: broker.avgPrice } : {}),
    };
    managed.orders.set(broker.tag, order);
    this.deps.logger.info('Order updated', {
      correlationId: managed.ctx.signalId,
      symbol: order.symbol,
      kind,
      side: order.side,
      orderType: order.orderType,
      quantity: order.quantity,
      status: order.status,
      price: order.price,
      triggerPrice: order.triggerPrice,
      filledQty: order.filledQty,
      avgPrice: order.avgPrice,
      reason: order.reason,
    });
    this.deps.bus.emit('order.updated', order, {
      correlationId: managed.ctx.signalId,
    });
  }

  private emitRejected(
    managed: Managed,
    kind: OrderKind,
    orderType: OrderType,
    error: unknown,
  ): void {
    const now = this.deps.clock.now();
    this.alert(
      'error',
      `${kind} order for ${managed.ctx.symbol} rejected: ${describe(error)}`,
    );
    this.deps.bus.emit(
      'order.updated',
      {
        id: this.deps.newId(),
        signalId: managed.ctx.signalId,
        symbol: managed.ctx.symbol,
        side: managed.ctx.side,
        kind,
        orderType,
        quantity: managed.ctx.plannedQty,
        status: 'REJECTED',
        filledQty: 0,
        createdAt: now,
        updatedAt: now,
      },
      { correlationId: managed.ctx.signalId },
    );
  }

  // ---- reconciliation, P&L, flat check ---------------------------------------

  private reconcileSoon(): void {
    this.enqueue(() => this.reconcile());
  }

  private async reconcile(): Promise<void> {
    const brokerOrders = await this.deps.gateway.orders();
    // Order updates are only hints and can be missed: re-apply the book's truth.
    for (const order of brokerOrders) {
      const signalId = this.resolveTag(order.tag)?.signalId;
      if (signalId && this.positions.has(signalId))
        await this.applyTruth(order);
    }
    const brokerPositions = await this.deps.gateway.positions();
    const tracked = [...this.positions.values()].map((m) => m.ctx);
    const plan = planReconcile(tracked, brokerPositions, brokerOrders);

    for (const signalId of plan.missingStops) {
      const managed = this.positions.get(signalId);
      if (managed && !managed.ctx.exiting) {
        this.alert(
          'warn',
          `Position ${managed.ctx.symbol} had no live stop; placing one`,
        );
        await this.placeStop(managed, managed.ctx.openQty, managed.ctx.stop);
      }
    }
    for (const mismatch of plan.quantityMismatches) {
      this.alert(
        'error',
        `Quantity mismatch for ${mismatch.signalId}: Execution ${mismatch.ours}, broker ${mismatch.broker}`,
      );
    }
    for (const signalId of plan.closedAtBroker) {
      const managed = this.positions.get(signalId);
      if (!managed) continue;
      this.alert(
        'error',
        `${managed.ctx.symbol} is flat at the broker but still open here; closing it locally`,
      );
      this.apply(managed, {
        type: 'STOP_FILLED',
        qty: managed.ctx.openQty,
        price: managed.ctx.stop,
      });
    }
    for (const unknown of plan.unknownPositions) {
      this.includeManualPosition(
        unknown.symbol,
        unknown.netQty,
        unknown.avgPrice,
      );
    }
  }

  /** A position we did not open: alert once and let Risk count it. */
  private includeManualPosition(
    symbol: string,
    netQty: number,
    avgPrice: number,
  ): void {
    if (this.manualAlerted.has(symbol)) return;
    this.manualAlerted.add(symbol);
    this.alert(
      'critical',
      `Unknown broker position in ${symbol} (${netQty}); treating it as a manual trade and counting it in risk`,
    );
    const now = this.deps.clock.now();
    this.deps.bus.emit('position.opened', {
      id: `manual:${symbol}`,
      signalId: `manual:${symbol}`,
      symbol,
      side: netQty > 0 ? 'BUY' : 'SELL',
      state: 'OPEN_FULL',
      quantity: Math.abs(netQty),
      entryPrice: avgPrice,
      stopLoss: 0,
      t1: 0,
      t2: 0,
      realizedPnl: 0,
      openedAt: now,
    });
  }

  private async verifyFlat(): Promise<void> {
    const open = (await this.deps.gateway.positions()).filter(
      (p) => p.netQty !== 0,
    );
    if (open.length > 0) {
      this.alert(
        'critical',
        `Not flat after square-off: ${open
          .map((p) => `${p.symbol} ${p.netQty}`)
          .join(', ')}`,
      );
    }
  }

  private emitPnl(force: boolean): void {
    const now = this.deps.clock.now().getTime();
    if (!force && now - this.lastPnlAt < this.config.pnlMinIntervalMs) return;
    let realized = this.closedRealized;
    let unrealized = 0;
    for (const managed of this.positions.values()) {
      if (managed.ctx.state === 'CLOSED') continue;
      const pnl = pnlOf(managed.ctx);
      realized += pnl.realized;
      unrealized += pnl.unrealized;
    }
    // Unchanged P&L (e.g. no open positions) is not news: skip it so the
    // event log is not flooded with one identical row per second.
    if (
      !force &&
      this.lastPnl?.realized === realized &&
      this.lastPnl.unrealized === unrealized
    ) {
      return;
    }
    this.lastPnlAt = now;
    this.lastPnl = { realized, unrealized };
    this.deps.bus.emit('pnl.updated', { realized, unrealized });
  }

  private restore(position: Position, openQty: number): Managed {
    const ctx = newPositionFromSaved(
      position,
      openQty,
      this.deps.tickSizes.tickSize(position.symbol),
      ratesFor(istDate(this.deps.clock.now())),
    );
    return {
      ctx,
      positionId: position.id,
      openedAt: position.openedAt,
      closedAt: undefined,
      seen: new Map(),
      exitReasons: new Map(),
      orders: new Map(),
      stopBusy: false,
      expiry: undefined,
      validUntil: position.openedAt,
    };
  }

  private alert(level: AlertLevel, message: string): void {
    this.deps.bus.emit('system.alert', { level, message });
  }
}

const isOpen = (ctx: PositionCtx): boolean =>
  ctx.state === 'OPEN_FULL' || ctx.state === 'OPEN_HALF_BE';

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

function newPositionFromSaved(
  position: Position,
  openQty: number,
  tickSize: number,
  costRates: CostRates,
): PositionCtx {
  const risk = Math.abs(position.entryPrice - position.stopLoss);
  return {
    signalId: position.signalId,
    fixedExits: hasFixedExits(position),
    symbol: position.symbol,
    side: position.side,
    state: position.state === 'OPEN_HALF_BE' ? 'OPEN_HALF_BE' : 'OPEN_FULL',
    plannedQty: position.quantity,
    entryQty: position.quantity,
    openQty,
    entryPrice: position.entryPrice,
    stop: position.stopLoss,
    t1: position.t1,
    t2: position.t2,
    riskPerShare: risk,
    tickSize,
    costRates,
    entryWorking: false,
    t1Done: position.state === 'OPEN_HALF_BE',
    exiting: undefined,
    candlesOpen: 0,
    realizedPnl: position.realizedPnl,
    lastPrice: undefined,
    stall: undefined,
  };
}
