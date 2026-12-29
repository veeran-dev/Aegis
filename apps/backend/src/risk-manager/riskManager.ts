import type { Bus } from '../bus/bus';
import type { Cancel, Clock } from '../clock/clock';
import { istDate } from '../clock/ist';
import { riskConfig, type RiskConfig } from '../config/risk';
import type { AppLogger } from '../logger/appLogger';
import { ratesFor } from '../shared/charges';
import { closedTradeCharges } from '../shared/tradeCost';
import type { FeedState } from '../types/core';
import type { Signal } from '../types/signal';
import { AccountTracker } from './accountTracker';
import { decideRisk } from './decide';
import {
  KILL_REASONS,
  KillSwitch,
  brokerRejectionsBreached,
  dailyLossBreached,
  lossStreakBreached,
} from './killSwitch';
import type {
  DailyStateStore,
  MarginProvider,
  MarketView,
  QuoteProvider,
  RestrictedList,
} from './ports';

export interface RiskManagerDeps {
  clock: Clock;
  /** Bus handle scoped to `risk-manager`. */
  bus: Bus;
  quotes: QuoteProvider;
  margin: MarginProvider;
  restricted: RestrictedList;
  /** Sector of a stock. Without one it cannot join another position. */
  sectorOf: (symbol: string) => string | undefined;
  /** Business group (e.g. Adani), for the few stocks that have one. */
  groupOf: (symbol: string) => string | undefined;
  store: DailyStateStore;
  logger: AppLogger;
  /** Read-only limits; defaults to `config/risk.ts` and is never modified. */
  cfg?: RiskConfig;
}

/**
 * Decides whether a signal may trade and how many shares, enforces the daily
 * limits and owns the kill switch. Plain code, no AI, no override path: every
 * `risk.approved` event comes from `decideRisk` having passed every check.
 *
 * Decisions run one at a time. An approved signal holds a "pending" slot
 * until its position opens, it expires, or its entry order fails, so two
 * signals approved back to back cannot together exceed a limit.
 */
export class RiskManager {
  private readonly cfg: RiskConfig;
  private readonly account: AccountTracker;
  private readonly killSwitch: KillSwitch;
  private readonly pendingTimers = new Map<string, Cancel>();
  private readonly rejectedOrders = new Set<string>();
  private chain: Promise<void> = Promise.resolve();
  private feed: FeedState | undefined;
  private feedTimer: Cancel | undefined;
  private tradeDate = '';
  private subscribed = false;

  constructor(private readonly deps: RiskManagerDeps) {
    this.cfg = deps.cfg ?? riskConfig;
    this.account = new AccountTracker(this.cfg.capital);
    this.killSwitch = new KillSwitch({
      announce: (event) => deps.bus.emit('killswitch.tripped', event),
      persist: async (state) => {
        await deps.store.save(this.account.toDailyState(this.tradeDate, state));
      },
      onPersistError: (error) => this.persistFailed(error),
    });
  }

  /**
   * Starts the trading day: clears the previous day when the process kept
   * running overnight, restores today's persisted state (a tripped kill switch
   * stays tripped across a restart) and subscribes to events. Starting the
   * same date again keeps the day as it is.
   */
  async start(): Promise<void> {
    const today = istDate(this.deps.clock.now());
    if (today === this.tradeDate) return;
    const saved = await this.deps.store.load(today);
    this.tradeDate = today;
    this.account.startNewDay();
    this.killSwitch.startNewDay();
    this.rejectedOrders.clear();
    if (saved) this.account.restore(saved);
    this.subscribe();
    if (saved?.killSwitch) {
      this.account.setKillSwitch(true);
      this.killSwitch.restore({
        reason: saved.killReason ?? 'restored',
        at: saved.killAt ?? this.deps.clock.now(),
      });
    }
  }

  stop(): void {
    this.feedTimer?.();
    for (const cancel of this.pendingTimers.values()) cancel();
    this.pendingTimers.clear();
  }

  /** Resolves when all decisions queued so far are done (tests, shutdown). */
  settle(): Promise<void> {
    return this.chain;
  }

  get isKillSwitchOn(): boolean {
    return this.killSwitch.isTripped;
  }

  /** Manual kill switch (operator command). */
  tripManually(reason: string = KILL_REASONS.manual): void {
    this.trip(`${KILL_REASONS.manual}: ${reason}`);
  }

  private subscribe(): void {
    if (this.subscribed) return;
    this.subscribed = true;
    const { bus } = this.deps;

    bus.on('signal.created', (e) => {
      const signal = e.payload;
      this.enqueue(() => this.decide(signal));
    });
    bus.on('pnl.updated', (e) => {
      this.account.onPnl(e.payload.realized, e.payload.unrealized);
      if (dailyLossBreached(this.account.snapshot(), this.cfg)) {
        this.trip(KILL_REASONS.dailyLoss);
      }
    });
    bus.on('position.opened', (e) => {
      this.account.onPositionOpened(e.payload);
      this.clearPendingTimer(e.payload.signalId);
      this.persistDay();
      this.armFeedTimer();
    });
    bus.on('position.updated', (e) =>
      this.account.onPositionUpdated(e.payload),
    );
    bus.on('position.closed', (e) => {
      this.account.onPositionClosed(
        e.payload,
        this.deps.clock.now(),
        closedTradeCharges(e.payload, ratesFor(this.tradeDate)),
      );
      this.persistDay();
      this.armFeedTimer();
      if (lossStreakBreached(this.account.snapshot(), this.cfg)) {
        this.trip(KILL_REASONS.lossStreak);
      }
    });
    bus.on('signal.expired', (e) => this.releaseSlot(e.payload.signalId));
    bus.on('order.updated', (e) => {
      const order = e.payload;
      if (order.status === 'REJECTED') {
        this.rejectedOrders.add(order.id);
        if (brokerRejectionsBreached(this.rejectedOrders.size, this.cfg)) {
          this.trip(KILL_REASONS.brokerRejections);
        }
      }
      if (
        order.kind === 'ENTRY' &&
        (order.status === 'REJECTED' || order.status === 'CANCELLED')
      ) {
        this.releaseSlot(order.signalId);
      }
    });
    bus.on('feed.health', (e) => {
      this.feed = e.payload.state;
      this.armFeedTimer();
    });
    bus.on('news.scored', (e) => this.account.onNews(e.payload));
  }

  private enqueue(work: () => Promise<void>): void {
    this.chain = this.chain.then(work).catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error);
      this.deps.logger.error('Risk decision failed', { reason });
      this.deps.bus.emit('system.alert', {
        level: 'error',
        message: `Risk decision failed: ${reason}`,
      });
    });
  }

  private async decide(signal: Signal): Promise<void> {
    const now = this.deps.clock.now();
    try {
      this.account.setMargin(await this.deps.margin.availableMargin());
    } catch (error) {
      // Unknown margin must never approve: the margin check fails on 0.
      this.account.setMargin(0);
      this.deps.logger.warn('Margin unavailable; rejecting by margin check', {
        reason: error instanceof Error ? error.message : String(error),
      });
    }

    const relatedHolding = this.relatedHolding(signal.symbol);
    const decision = decideRisk(
      signal,
      this.account.snapshot(),
      {
        now,
        feed: this.feed,
        quote: this.deps.quotes.quote(signal.symbol),
        restricted: this.deps.restricted.isRestricted(signal.symbol),
        ...(relatedHolding ? { relatedHolding } : {}),
        recentNews: this.account.recentNews(
          signal.symbol,
          now,
          this.cfg.highImpactNewsLookbackMinutes,
        ),
      },
      this.cfg,
      now,
    );

    if (decision.approved) this.reserve(signal, decision.quantity);
    const account = this.account.snapshot();
    this.deps.logger.info(
      decision.approved ? 'Risk approved' : 'Risk rejected',
      {
        correlationId: signal.id,
        symbol: signal.symbol,
        side: signal.side,
        quantity: decision.quantity,
        riskPerShare: signal.riskPerShare,
        riskAmount: decision.quantity * signal.riskPerShare,
        failed: decision.checks.filter((c) => !c.passed).map((c) => c.id),
        checks: decision.checks.map(
          (c) => `${c.id} ${c.passed ? 'PASS' : 'FAIL'}: ${c.detail}`,
        ),
        availableMargin: account.availableMargin,
        openPositions: account.openPositions.length,
        pending: account.pending.length,
        tradesToday: account.tradesToday,
      },
    );
    this.deps.bus.emit(
      decision.approved ? 'risk.approved' : 'risk.rejected',
      { signal, decision },
      { correlationId: signal.id },
    );
  }

  /** An open or pending stock that would likely fall together with `symbol`. */
  private relatedHolding(symbol: string): MarketView['relatedHolding'] {
    const { sectorOf, groupOf } = this.deps;
    const sector = sectorOf(symbol);
    const group = groupOf(symbol);
    const { openPositions, pending } = this.account.snapshot();
    for (const held of [...openPositions, ...pending]) {
      if (held.symbol === symbol) continue;
      const other = sectorOf(held.symbol);
      const reason =
        sector === undefined || other === undefined
          ? `sector of ${sector === undefined ? symbol : held.symbol} unknown`
          : other === sector
          ? `same sector (${sector})`
          : group !== undefined && groupOf(held.symbol) === group
          ? `same business group (${group})`
          : undefined;
      if (reason) return { symbol: held.symbol, reason };
    }
    return undefined;
  }

  /** Holds a slot for an approved entry until it fills, expires or fails. */
  private reserve(signal: Signal, quantity: number): void {
    this.account.reserve({
      signalId: signal.id,
      symbol: signal.symbol,
      side: signal.side,
      quantity,
      entry: signal.entry,
      stopLoss: signal.stopLoss,
      expiresAt: signal.validUntil,
    });
    const wait = Math.max(
      0,
      signal.validUntil.getTime() - this.deps.clock.now().getTime(),
    );
    this.pendingTimers.set(
      signal.id,
      this.deps.clock.after(wait, () => this.releaseSlot(signal.id)),
    );
  }

  private releaseSlot(signalId: string): void {
    if (this.pendingTimers.has(signalId)) {
      this.deps.logger.debug('Pending risk slot released', {
        correlationId: signalId,
      });
    }
    this.account.release(signalId);
    this.clearPendingTimer(signalId);
  }

  private clearPendingTimer(signalId: string): void {
    this.pendingTimers.get(signalId)?.();
    this.pendingTimers.delete(signalId);
  }

  private trip(reason: string): void {
    if (!this.killSwitch.trip(reason, this.deps.clock.now())) return;
    this.account.setKillSwitch(true);
    this.deps.logger.error('Kill switch tripped', { reason });
    this.deps.bus.emit('system.alert', {
      level: 'critical',
      message: `Kill switch tripped: ${reason}`,
    });
  }

  /** Feed DOWN with open positions for too long trips the kill switch. */
  private armFeedTimer(): void {
    this.feedTimer?.();
    this.feedTimer = undefined;
    if (
      this.feed !== 'DOWN' ||
      !this.account.hasOpenPositions() ||
      this.killSwitch.isTripped
    ) {
      return;
    }
    this.feedTimer = this.deps.clock.after(
      this.cfg.feedDownKillSwitchSeconds * 1000,
      () => {
        if (this.feed === 'DOWN' && this.account.hasOpenPositions()) {
          this.trip(KILL_REASONS.feedDown);
        }
      },
    );
  }

  private persistDay(): void {
    this.deps.store
      .save(this.account.toDailyState(this.tradeDate, this.killSwitch.state))
      .catch((error: unknown) => this.persistFailed(error));
  }

  private persistFailed(error: unknown): void {
    const reason = error instanceof Error ? error.message : String(error);
    this.deps.logger.error('Could not persist daily risk state', { reason });
    this.deps.bus.emit('system.alert', {
      level: this.killSwitch.isTripped ? 'critical' : 'error',
      message: `Daily risk state not persisted: ${reason}`,
    });
  }
}
