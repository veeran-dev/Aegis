import type { Bus } from '../bus/bus';
import type { Cancel, Clock } from '../clock/clock';
import { formatIst, istMinutesOfDay, parseHhmm } from '../clock/ist';
import { marketConfig } from '../config/market';
import { riskConfig } from '../config/risk';
import { rules, type RulesConfig } from '../config/rules';
import type { AppLogger } from '../logger/appLogger';
import type { FeedState } from '../types/core';
import type { IndicatorSnapshot } from '../types/indicators';
import type { LevelsSnapshot } from '../types/levels';
import type { PlanRank, StockPlan } from '../types/plan';
import type { Bias, Signal } from '../types/signal';
import { ContextBuilder } from './contextBuilder';
import {
  evaluateStock,
  type EvaluationInput,
  type EvaluationResult,
} from './evaluate';
import { rankStocks } from './dayRank';
import {
  evaluateMorningPlan,
  limitPlanned,
  openingRange,
  planStock,
} from './morningPlan';
import { rankPlans } from './planRank';
import { evaluatePractice } from './practice';
import { checkTradePlan, type RankPlace } from './tradePlan';
import { isNiftyShock } from './layers/gates';
import { stockBias } from './layers/bias';
import { niftyRegime, type NiftyState } from './layers/regime';
import { regimeDiagnostics } from './layers/regimeDiagnostics';
import type {
  EventCalendar,
  IndicatorHistory,
  NewsScoreProvider,
  SectorProvider,
  TickSizeProvider,
} from './ports';
import {
  initialMachine,
  transition,
  type MachineEvent,
  type SymbolMachine,
} from './stateMachine';
import type { Regime } from '../types/core';

const MINUTE_MS = 60_000;
const QUARTER_HOUR = 15;

export interface SignalEngineDeps {
  clock: Clock;
  /** Bus handle scoped to `signal-engine`. */
  bus: Bus;
  history: IndicatorHistory;
  news: NewsScoreProvider;
  tickSizes: TickSizeProvider;
  sectors: SectorProvider;
  events: EventCalendar;
  logger: AppLogger;
  /** Creates signal ids (UUID v7 in production, a counter in tests). */
  newId: () => string;
  config?: RulesConfig;
  maxTradesPerDay?: number;
}

interface SymbolRuntime {
  machine: SymbolMachine;
  levels?: LevelsSnapshot;
  /** Bias from the last clean 15m close. */
  bias: Bias;
  /** Count of 5m candles seen today; used for the stop-out cooldown filter. */
  candleIndex: number;
  lastStopOutIndex?: number;
  /** Practice mode takes one trade per stock per day. */
  practiceTaken?: boolean;
  /** The morning plan trades a stock once a day. */
  tradedToday?: boolean;
}

interface Batch {
  /** Candle end the batch belongs to. */
  at: number;
  snap5: Map<string, IndicatorSnapshot>;
  snap15: Map<string, IndicatorSnapshot>;
  cancelTimer?: Cancel;
}

/**
 * The signal engine. It consumes indicator snapshots, levels and system
 * events, applies the rule set to every stock on each 5m close, and emits
 * complete `signal.created` events. It never sizes or places orders.
 *
 * Snapshots of one candle are collected for a short window (or until every
 * watchlist symbol has reported), then evaluated together so that signals can
 * be ranked and emitted best first.
 */
export class SignalEngine {
  private readonly config: RulesConfig;
  private readonly maxTrades: number;
  private readonly contexts: ContextBuilder;
  private readonly runtimes = new Map<string, SymbolRuntime>();
  private readonly batches = new Map<number, Batch>();
  private readonly liveSignals = new Map<string, string>();
  private readonly openPositions = new Map<string, string | undefined>();
  private stocks: readonly string[] = [];
  private indexSymbol = '';
  private subscribed = false;
  private lastFlushedAt = Number.NEGATIVE_INFINITY;

  private feed: FeedState | undefined;
  private killSwitch = false;
  private tradesToday = 0;
  private regime: Regime | undefined;
  private niftyChange15mPct: number | undefined;
  private shockUntil = Number.NEGATIVE_INFINITY;
  private indexLevels: LevelsSnapshot | undefined;
  /**
   * Today's scanner selection. Undefined until the scanner reports (or when
   * it is disabled): then every watchlist stock may trade.
   */
  private selected: ReadonlySet<string> | undefined;
  /** Today's table of the morning plan; empty with `planRank` off. */
  private planRanks: ReadonlyMap<string, PlanRank> = new Map();
  private latestIndex5m: IndicatorSnapshot | undefined;
  /** Latest day rank of each watched stock; empty until the first ranking. */
  private dayRanks: ReadonlyMap<string, RankPlace> = new Map();

  constructor(private readonly deps: SignalEngineDeps) {
    this.config = deps.config ?? rules;
    this.maxTrades = deps.maxTradesPerDay ?? riskConfig.maxTradesPerDay;
    this.contexts = new ContextBuilder(
      deps.history,
      deps.news,
      deps.tickSizes,
      marketConfig.indicators.historySize,
    );
  }

  /** Starts a trading day for the given stocks and the regime index. */
  start(stocks: readonly string[], indexSymbol: string): void {
    this.stop();
    this.stocks = [...stocks].sort();
    this.indexSymbol = indexSymbol;
    this.runtimes.clear();
    this.batches.clear();
    this.liveSignals.clear();
    this.openPositions.clear();
    this.lastFlushedAt = Number.NEGATIVE_INFINITY;
    this.feed = undefined;
    this.killSwitch = false;
    this.tradesToday = 0;
    this.regime = undefined;
    this.niftyChange15mPct = undefined;
    this.shockUntil = Number.NEGATIVE_INFINITY;
    this.indexLevels = undefined;
    this.selected = undefined;
    this.planRanks = new Map();
    this.latestIndex5m = undefined;
    this.dayRanks = new Map();
    for (const symbol of this.stocks) {
      this.runtimes.set(symbol, {
        machine: transition(initialMachine(), {
          type: 'DISABLE',
          reason: 'levels not loaded',
        }),
        bias: 'NONE',
        candleIndex: 0,
      });
    }
    this.subscribe();
  }

  stop(): void {
    for (const batch of this.batches.values()) batch.cancelTimer?.();
    this.batches.clear();
  }

  /** Current state of a symbol (for health endpoints and tests). */
  stateOf(symbol: string): SymbolMachine | undefined {
    return this.runtimes.get(symbol)?.machine;
  }

  /** Whether `symbol` may open new trades today (scanner selection). */
  isSelected(symbol: string): boolean {
    return this.selected === undefined || this.selected.has(symbol);
  }

  private subscribe(): void {
    if (this.subscribed) return;
    this.subscribed = true;
    const { bus } = this.deps;
    bus.on('levels.ready', (e) => this.onLevelsReady(e.payload));
    bus.on('levels.updated', (e) => this.onLevelsUpdated(e.payload));
    bus.on('watchlist.selected', (e) => {
      this.selected = new Set(e.payload.selected);
    });
    bus.on('indicators.updated', (e) => this.onSnapshot(e.payload));
    bus.on('feed.health', (e) => {
      this.feed = e.payload.state;
    });
    bus.on('killswitch.tripped', () => {
      this.killSwitch = true;
    });
    bus.on('risk.rejected', (e) =>
      this.apply(e.payload.signal.symbol, { type: 'RISK_REJECTED' }),
    );
    bus.on('signal.expired', (e) => {
      const symbol = this.liveSignals.get(e.payload.signalId);
      if (symbol) this.apply(symbol, { type: 'SIGNAL_EXPIRED' });
    });
    bus.on('order.updated', (e) => {
      const order = e.payload;
      if (
        order.kind === 'ENTRY' &&
        (order.status === 'CANCELLED' || order.status === 'REJECTED')
      ) {
        this.apply(order.symbol, { type: 'ENTRY_FAILED' });
      }
    });
    bus.on('position.opened', (e) => {
      const { symbol } = e.payload;
      this.tradesToday += 1;
      this.openPositions.set(symbol, this.deps.sectors.sectorOf(symbol));
      const traded = this.runtimes.get(symbol);
      if (traded) traded.tradedToday = true;
      this.apply(symbol, { type: 'POSITION_OPENED' });
    });
    bus.on('position.closed', (e) => {
      const { symbol, exitReason } = e.payload;
      this.openPositions.delete(symbol);
      const runtime = this.runtimes.get(symbol);
      if (runtime && exitReason === 'STOP') {
        runtime.lastStopOutIndex = runtime.candleIndex;
      }
      this.apply(symbol, {
        type: 'POSITION_CLOSED',
        cooldownCandles: this.config.filters.cooldownCandles,
      });
    });
  }

  private apply(symbol: string, event: MachineEvent): void {
    const runtime = this.runtimes.get(symbol);
    if (!runtime) return;
    const before = runtime.machine.state;
    runtime.machine = transition(runtime.machine, event);
    if (runtime.machine.state !== before) {
      this.deps.logger.debug('Symbol state changed', {
        symbol,
        event: event.type,
        from: before,
        to: runtime.machine.state,
      });
    }
  }

  private onLevelsReady(list: readonly LevelsSnapshot[]): void {
    this.indexLevels = list.find((l) => l.symbol === this.indexSymbol);
    for (const symbol of this.stocks) {
      const runtime = this.runtimes.get(symbol);
      if (!runtime) continue;
      const levels = list.find((l) => l.symbol === symbol);
      if (levels) {
        runtime.levels = levels;
        runtime.machine = transition(runtime.machine, { type: 'ENABLE' });
      } else {
        runtime.levels = undefined;
        runtime.machine = transition(runtime.machine, {
          type: 'DISABLE',
          reason: 'missing levels',
        });
        this.deps.logger.warn('Symbol disabled: no levels for today', {
          symbol,
        });
      }
    }
    this.deps.logger.info('Levels received', {
      enabled: this.stocks.filter(
        (s) => this.runtimes.get(s)?.machine.state !== 'DISABLED',
      ),
      index: this.indexLevels ? 'ok' : 'missing',
    });
    this.publishPlan('BEFORE_OPEN');
  }

  private onLevelsUpdated(list: readonly LevelsSnapshot[]): void {
    for (const levels of list) {
      if (levels.symbol === this.indexSymbol) this.indexLevels = levels;
      const runtime = this.runtimes.get(levels.symbol);
      if (runtime && runtime.machine.state !== 'DISABLED') {
        runtime.levels = levels;
      }
    }
  }

  private onSnapshot(snapshot: IndicatorSnapshot): void {
    const known =
      snapshot.symbol === this.indexSymbol ||
      this.runtimes.has(snapshot.symbol);
    const at = snapshot.ts.getTime();
    // Late or re-emitted (repaired) snapshots never trigger evaluation.
    if (!known || at <= this.lastFlushedAt) return;

    const batch = this.batchFor(at);
    (snapshot.timeframe === '5m' ? batch.snap5 : batch.snap15).set(
      snapshot.symbol,
      snapshot,
    );
    if (this.isComplete(batch)) this.flush(at, 'complete');
  }

  private batchFor(at: number): Batch {
    let batch = this.batches.get(at);
    if (!batch) {
      batch = { at, snap5: new Map(), snap15: new Map() };
      batch.cancelTimer = this.deps.clock.after(
        this.config.engine.batchWindowMs,
        () => this.flush(at, 'timeout'),
      );
      this.batches.set(at, batch);
    }
    return batch;
  }

  /** Every enabled stock and the index reported (and their 15m on quarter hours). */
  private isComplete(batch: Batch): boolean {
    const expected = [
      this.indexSymbol,
      ...this.stocks.filter(
        (s) => this.runtimes.get(s)?.machine.state !== 'DISABLED',
      ),
    ];
    const quarter =
      (istMinutesOfDay(new Date(batch.at)) - parseHhmm('09:15')) %
        QUARTER_HOUR ===
      0;
    return expected.every(
      (symbol) =>
        batch.snap5.has(symbol) && (!quarter || batch.snap15.has(symbol)),
    );
  }

  private flush(at: number, why: 'complete' | 'timeout'): void {
    const batch = this.batches.get(at);
    if (!batch) return;
    batch.cancelTimer?.();
    this.batches.delete(at);
    this.lastFlushedAt = Math.max(this.lastFlushedAt, at);
    const { logger } = this.deps;
    const candle = formatIst(new Date(at)).slice(11, 16);
    const missing = [this.indexSymbol, ...this.stocks].filter(
      (symbol) => !batch.snap5.has(symbol),
    );
    logger.debug('Candle batch flushed', {
      candle,
      why,
      received5m: batch.snap5.size,
      received15m: batch.snap15.size,
      missing,
    });

    this.updateRegime(batch);
    this.updateBiases(batch);
    this.updateDayRanks(batch);
    const { enabled: planned, rangeMinutes } = this.config.morningPlan;
    if (
      planned &&
      istMinutesOfDay(new Date(at)) === parseHhmm('09:15') + rangeMinutes
    ) {
      this.publishPlan('OPENING_RANGE', batch);
    }

    const candidates: Array<{ signal: Signal; score: number }> = [];
    const reasons: Record<string, number> = {};
    const notSelected: string[] = [];
    const noSnapshot: string[] = [];
    const checks: Array<{
      symbol: string;
      runtime: SymbolRuntime;
      input: EvaluationInput;
      result: EvaluationResult;
    }> = [];
    for (const symbol of this.stocks) {
      // Not picked by today's scanner: no new trades (no evaluation either).
      if (!this.isSelected(symbol)) {
        notSelected.push(symbol);
        continue;
      }
      const snapshot = batch.snap5.get(symbol);
      const runtime = this.runtimes.get(symbol);
      if (!snapshot || !runtime) {
        noSnapshot.push(symbol);
        continue;
      }
      const input = this.inputFor(symbol, runtime, snapshot);
      const result = checkTradePlan(
        planned
          ? evaluateMorningPlan(
              {
                ...input,
                ...this.indexContext(),
                taken: runtime.tradedToday === true,
                rank: this.planRanks.get(symbol),
              },
              this.config,
            )
          : evaluateStock(input, this.config),
        input,
        this.dayRanks.get(symbol),
        this.config,
      );
      checks.push({ symbol, runtime, input, result });
    }
    const outcomes = planned
      ? limitPlanned(
          checks.map((c) => c.result),
          this.plannedTradesLeft(),
          this.config,
        )
      : checks.map((c) => c.result);
    for (const [i, { symbol, runtime, input }] of checks.entries()) {
      const result = outcomes[i];
      const place = this.dayRanks.get(symbol);
      const { evaluation } = result;
      this.deps.bus.emit('rule.evaluated', evaluation);
      const reason =
        evaluation.outcome === 'SIGNAL'
          ? 'SIGNAL'
          : `L${evaluation.layer} ${evaluation.reason ?? 'no reason'}`;
      reasons[reason] = (reasons[reason] ?? 0) + 1;
      logger.debug('Stock evaluated', {
        candle,
        symbol,
        outcome: evaluation.outcome,
        layer: evaluation.layer,
        reason: evaluation.reason,
        regime: evaluation.regime ?? 'UNKNOWN',
        bias: evaluation.bias,
        setupTried: evaluation.setupTried,
        failed: evaluation.results
          .filter((r) => r.required && !r.passed)
          .map((r) => `${r.id}: ${r.detail}`),
      });
      if (result.signal && result.score !== undefined) {
        candidates.push({ signal: result.signal, score: result.score });
      } else if (this.config.practice.enabled && !planned) {
        const found = evaluatePractice(
          {
            ...input,
            ...this.indexContext(),
            taken: runtime.practiceTaken === true,
          },
          this.config,
        );
        if (!found) continue;
        const practice = checkTradePlan(found, input, place, this.config);
        this.deps.bus.emit('rule.evaluated', practice.evaluation);
        logger.info('Practice entry checked', {
          candle,
          symbol,
          outcome: practice.evaluation.outcome,
          reason: practice.evaluation.reason,
        });
        if (practice.signal) {
          runtime.practiceTaken = true;
          candidates.push({ signal: practice.signal, score: 0 });
        }
      }
    }
    logger.info('Candle evaluated', {
      candle,
      why,
      regime: this.regime ?? 'UNKNOWN',
      evaluated: Object.values(reasons).reduce((n, v) => n + v, 0),
      outcomes: reasons,
      signals: candidates.map((c) => `${c.signal.symbol} ${c.signal.side}`),
      ...(notSelected.length > 0 ? { notSelected } : {}),
      ...(noSnapshot.length > 0 ? { noSnapshot } : {}),
      ...(this.killSwitch ? { killSwitch: true } : {}),
    });
    this.emitRanked(candidates);
  }

  /** Today's index candles and its previous close. */
  private indexContext() {
    return {
      indexWindow: this.latestIndex5m
        ? this.contexts.windowFor(this.indexSymbol, this.latestIndex5m)
        : [],
      indexPreviousClose: this.indexLevels?.pdc,
    };
  }

  /** Morning-plan trades still free today; waiting entries hold their place. */
  private plannedTradesLeft(): number {
    const waiting = [...this.runtimes.values()].filter(
      (r) => r.machine.state === 'SIGNALED',
    ).length;
    return this.config.morningPlan.maxTrades - this.tradesToday - waiting;
  }

  /** Publishes the day's list: levels, stops and targets of every pick. */
  private publishPlan(
    stage: 'BEFORE_OPEN' | 'OPENING_RANGE',
    batch?: Batch,
  ): void {
    if (!this.config.morningPlan.enabled) return;
    const found = this.stocks.flatMap((symbol): StockPlan[] => {
      const levels = this.runtimes.get(symbol)?.levels;
      if (!levels || !this.isSelected(symbol)) return [];
      const snapshot = batch?.snap5.get(symbol);
      const range = snapshot
        ? openingRange(this.contexts.windowFor(symbol, snapshot), this.config)
        : undefined;
      if (batch && !range) {
        return [{ symbol, sides: [], reason: 'opening range not complete' }];
      }
      return [
        planStock(levels, range, this.contexts.tickSize(symbol), this.config),
      ];
    });
    const plans = this.config.planRank.enabled ? this.rankPlans(found) : found;
    this.deps.bus.emit('plan.ready', {
      at: this.deps.clock.now(),
      stage,
      plans,
    });
  }

  /** The day's table; a pick that lost its plan hands its place on. */
  private rankPlans(plans: readonly StockPlan[]): StockPlan[] {
    const order = [...(this.selected ?? this.stocks)];
    const ranked = rankPlans(
      plans.flatMap((plan) => {
        const levels = this.runtimes.get(plan.symbol)?.levels;
        return levels
          ? [{ plan, levels, scannerPlace: order.indexOf(plan.symbol) }]
          : [];
      }),
      this.config,
    );
    this.planRanks = new Map(
      ranked.flatMap((p) => (p.rank ? [[p.symbol, p.rank]] : [])),
    );
    return ranked;
  }

  private inputFor(
    symbol: string,
    runtime: SymbolRuntime,
    snapshot: IndicatorSnapshot,
  ): EvaluationInput {
    runtime.candleIndex += 1;
    runtime.machine = transition(runtime.machine, { type: 'CANDLE_CLOSED' });

    const sector = this.deps.sectors.sectorOf(symbol);
    const openSectors = new Set<string>();
    for (const [other, otherSector] of this.openPositions) {
      if (other !== symbol && otherSector !== undefined) {
        openSectors.add(otherSector);
      }
    }
    // An entry that is still waiting to fill takes its sector too.
    for (const [other, { machine }] of this.runtimes) {
      const otherSector = this.deps.sectors.sectorOf(other);
      if (
        other !== symbol &&
        machine.state === 'SIGNALED' &&
        otherSector !== undefined
      ) {
        openSectors.add(otherSector);
      }
    }
    return {
      symbol,
      machineState: runtime.machine.state,
      snapshot,
      window: this.contexts.windowFor(symbol, snapshot),
      ...(this.config.biggerMoves.enabled || this.config.atrPlan.enabled
        ? { longerWindow: this.contexts.longerWindowFor(symbol, snapshot.ts) }
        : {}),
      levels: runtime.levels,
      tickSize: this.contexts.tickSize(symbol),
      newsScore: this.contexts.newsScore(symbol, snapshot.ts),
      bias: runtime.bias,
      regime: this.regime,
      gates: {
        killSwitch: this.killSwitch,
        feed: this.feed,
        tradesToday: this.tradesToday,
        maxTradesPerDay: this.maxTrades,
        upcomingEvent: this.deps.events.eventWithin(snapshot.ts, 15, symbol),
        niftyChange15mPct: this.niftyChange15mPct,
        niftyShockActive: snapshot.ts.getTime() < this.shockUntil,
      },
      sector,
      openSectors,
      candlesSinceStopOut:
        runtime.lastStopOutIndex === undefined
          ? undefined
          : runtime.candleIndex - runtime.lastStopOutIndex,
      newId: this.deps.newId,
      createdAt: this.deps.clock.now(),
    };
  }

  /**
   * Ranks the watched stocks from `dayRank.from`, every `everyMinutes`. After
   * a restart the first candle ranks at once. Stocks without a candle in this
   * batch or without levels keep no rank and count as last.
   */
  private updateDayRanks(batch: Batch): void {
    const { enabled, from, everyMinutes } = this.config.dayRank;
    if (!enabled) return;
    const since = istMinutesOfDay(new Date(batch.at)) - parseHhmm(from);
    if (since < 0) return;
    if (this.dayRanks.size > 0 && since % everyMinutes !== 0) return;
    const stocks = this.stocks.filter((s) => this.isSelected(s));
    const ranked = rankStocks(
      stocks.flatMap((symbol) => {
        const snapshot = batch.snap5.get(symbol);
        const levels = this.runtimes.get(symbol)?.levels;
        if (!snapshot || !levels) return [];
        return [
          {
            symbol,
            window: this.contexts.windowFor(symbol, snapshot),
            atrDaily: levels.atrDaily,
            previousClose: levels.pdc,
          },
        ];
      }),
      this.config,
    );
    if (ranked.length === 0) return;
    const order = ranked.map((r) => r.symbol);
    const unranked = stocks.filter((symbol) => !order.includes(symbol));
    this.dayRanks = new Map([
      ...order.map((symbol, i): [string, RankPlace] => [
        symbol,
        { rank: i + 1, of: stocks.length },
      ]),
      ...unranked.map((symbol): [string, RankPlace] => [
        symbol,
        { rank: stocks.length, of: stocks.length },
      ]),
    ]);
    this.deps.logger.info('Watched stocks ranked', {
      candle: formatIst(new Date(batch.at)).slice(11, 16),
      mayTrade: order.slice(0, this.config.dayRank.top),
      ranks: ranked,
      unranked,
    });
  }

  /** Layer 1: recomputed once per 15m candle from the Nifty. */
  private updateRegime(batch: Batch): void {
    const index5m = batch.snap5.get(this.indexSymbol);
    if (index5m && !index5m.dirty) this.latestIndex5m = index5m;

    const index15m = batch.snap15.get(this.indexSymbol);
    if (!index15m || index15m.dirty) return;

    const change = ((index15m.close - index15m.open) / index15m.open) * 100;
    this.niftyChange15mPct = change;
    if (isNiftyShock(change, this.config)) {
      this.shockUntil =
        index15m.ts.getTime() +
        this.config.regime.shockPauseMinutes * MINUTE_MS;
    }

    const base = this.latestIndex5m;
    const previousClose = this.indexLevels?.pdc;
    if (!base || previousClose === undefined) {
      this.deps.logger.warn(
        'Nifty regime unavailable: missing 5m data or levels',
        { has5m: base !== undefined, hasLevels: previousClose !== undefined },
      );
      return;
    }
    const state: NiftyState = {
      close: base.close,
      vwap: base.vwap,
      ema9_15m: index15m.ema9,
      ema20_15m: index15m.ema20,
      dayChangePct: ((base.close - previousClose) / previousClose) * 100,
    };
    const previousRegime = this.regime;
    this.regime = niftyRegime(state, this.config);
    this.deps.logger.info('Nifty regime', {
      regime: this.regime,
      previous: previousRegime ?? 'UNKNOWN',
      close: state.close,
      vwap: state.vwap,
      ema9_15m: state.ema9_15m,
      ema20_15m: state.ema20_15m,
      dayChangePct: Math.round(state.dayChangePct * 1000) / 1000,
      change15mPct: Math.round(change * 1000) / 1000,
    });
    this.deps.bus.emit('regime.updated', {
      regime: this.regime,
      at: index15m.ts,
      diagnostics: this.regimeDiagnostics(index15m),
    });
  }

  private regimeDiagnostics(snapshot: IndicatorSnapshot) {
    const lookback = this.config.regime.volatilityLookback15m;
    const history = this.deps.history
      .getHistory(this.indexSymbol, '15m', lookback + 1)
      .filter(
        (item) => !item.dirty && item.ts.getTime() < snapshot.ts.getTime(),
      );
    const slopeHistory =
      history[history.length - this.config.regime.emaSlopeLookback15m];
    const ema9SlopePct =
      slopeHistory && slopeHistory.ema9 !== 0
        ? ((snapshot.ema9 - slopeHistory.ema9) / slopeHistory.ema9) * 100
        : undefined;
    const previousAtrPcts = history
      .slice(-lookback)
      .map((item) =>
        item.close > 0 ? (item.atr14 / item.close) * 100 : Number.NaN,
      );

    return regimeDiagnostics(
      {
        adx14: snapshot.adx14,
        ema9SlopePct,
        currentAtrPct:
          snapshot.close > 0
            ? (snapshot.atr14 / snapshot.close) * 100
            : Number.NaN,
        previousAtrPcts,
      },
      this.config,
    );
  }

  /** Layer 2: stock bias, recomputed on each clean 15m close. */
  private updateBiases(batch: Batch): void {
    for (const [symbol, snapshot] of batch.snap15) {
      const runtime = this.runtimes.get(symbol);
      if (!runtime?.levels || snapshot.dirty) continue;
      const { levels } = runtime;
      const previousBias = runtime.bias;
      runtime.bias = stockBias({
        price: snapshot.close,
        dailyClose: levels.pdc,
        dailyEma20: levels.dailyEma20,
        pdh: levels.pdh,
        pdl: levels.pdl,
        tc: levels.tc,
        bc: levels.bc,
        m15: snapshot,
      });
      if (runtime.bias !== previousBias) {
        this.deps.logger.info('Stock bias changed', {
          symbol,
          from: previousBias,
          to: runtime.bias,
          price: snapshot.close,
        });
      }
    }
  }

  /** Emits the best signals first; ties break on symbol for determinism. */
  private emitRanked(
    candidates: Array<{ signal: Signal; score: number }>,
  ): void {
    if (this.killSwitch) {
      if (candidates.length > 0) {
        this.deps.logger.warn('Signals dropped: kill switch is on', {
          symbols: candidates.map((c) => c.signal.symbol),
        });
      }
      return;
    }
    const ranked = [...candidates].sort(
      (a, b) =>
        b.score - a.score || a.signal.symbol.localeCompare(b.signal.symbol),
    );
    for (const { signal, score } of ranked) {
      this.deps.logger.info('Signal created', {
        correlationId: signal.id,
        symbol: signal.symbol,
        side: signal.side,
        setup: signal.setup,
        entryType: signal.entryType,
        entry: signal.entry,
        stopLoss: signal.stopLoss,
        t1: signal.t1,
        t2: signal.t2,
        score,
      });
      this.apply(signal.symbol, { type: 'SIGNAL_CREATED' });
      this.liveSignals.set(signal.id, signal.symbol);
      this.deps.bus.emit('signal.created', signal, {
        correlationId: signal.id,
      });
    }
  }
}
