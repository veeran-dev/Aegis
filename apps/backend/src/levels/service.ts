import type { Bus } from '../bus/bus';
import type { Clock } from '../clock/clock';
import { istDate } from '../clock/ist';
import { marketConfig, type MarketConfig } from '../config/market';
import { rules, type RulesConfig } from '../config/rules';
import type { AppLogger } from '../logger/appLogger';
import type {
  CandleReader,
  DailyCandleStore,
} from '../market-data/candleRepository';
import { sessionFor } from '../market-data/sessionBuckets';
import type { Candle } from '../types/candle';
import type { LevelsSnapshot } from '../types/levels';
import {
  InsufficientDataError,
  applyOpeningRange,
  atrWilder,
  buildLevelsSnapshot,
} from './calc';
import type { LevelsStore } from './levelsStore';
import { pastBreaksOf } from './pastBreaks';

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const FIVE_MINUTES = 5;

export interface LevelsServiceDeps {
  clock: Clock;
  /** Bus handle scoped to `levels`. */
  bus: Bus;
  daily: DailyCandleStore;
  intraday: CandleReader;
  store: LevelsStore;
  logger: AppLogger;
  config?: MarketConfig;
  /** Day-type thresholds; defaults to config/rules.ts. */
  cpr?: RulesConfig['cpr'];
  /** With `planRank` on, past breaks are added to every snapshot. */
  planRules?: RulesConfig;
}

/**
 * Pre-market levels and daily context. `run()` computes levels for every
 * symbol and emits `levels.ready`; a symbol with missing data is excluded and
 * raises a `system.alert` (levels are never guessed). When the third 5m candle
 * closes (09:30) the opening range is added and `levels.updated` is emitted.
 */
export class LevelsService {
  private readonly config: MarketConfig;
  private readonly snapshots = new Map<string, LevelsSnapshot>();
  private chain: Promise<void> = Promise.resolve();
  private subscribed = false;

  constructor(private readonly deps: LevelsServiceDeps) {
    this.config = deps.config ?? marketConfig;
  }

  /** Computes levels for `symbols` and emits `levels.ready`. */
  run(symbols: readonly string[]): Promise<LevelsSnapshot[]> {
    this.subscribe();
    let result: LevelsSnapshot[] = [];
    const task = this.enqueue(async () => {
      result = await this.compute(symbols);
    });
    return task.then(() => result);
  }

  /** The current snapshot of a symbol (undefined if it was excluded). */
  get(symbol: string): LevelsSnapshot | undefined {
    return this.snapshots.get(symbol);
  }

  settle(): Promise<void> {
    return this.chain;
  }

  private subscribe(): void {
    if (this.subscribed) return;
    this.subscribed = true;
    this.deps.bus.on('candle.closed', (event) => {
      const candle = event.payload;
      if (candle.timeframe === '5m' && this.completesOpeningRange(candle)) {
        void this.enqueue(() => this.updateOpeningRange(candle.symbol));
      }
    });
    this.deps.bus.on('candle.repaired', (event) => {
      const { symbol, from, to } = event.payload;
      const { start, end } = this.openingWindow();
      if (from < end && to > start) {
        void this.enqueue(() => this.updateOpeningRange(symbol));
      }
    });
  }

  private enqueue(work: () => Promise<void>): Promise<void> {
    const run = this.chain.then(work).catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error);
      this.deps.logger.error('Levels task failed', { reason });
      this.alert('error', `Levels task failed: ${reason}`);
    });
    this.chain = run;
    return run;
  }

  private async compute(symbols: readonly string[]): Promise<LevelsSnapshot[]> {
    const now = this.deps.clock.now();
    const tradeDate = istDate(now);
    const ready: LevelsSnapshot[] = [];
    this.snapshots.clear();

    for (const symbol of symbols) {
      try {
        const snapshot = await this.levelsFor(symbol, tradeDate);
        await this.deps.store.save(snapshot, now);
        this.snapshots.set(symbol, snapshot);
        ready.push(snapshot);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        this.deps.logger.error('Levels excluded a symbol', { symbol, reason });
        this.alert(
          error instanceof InsufficientDataError ? 'error' : 'critical',
          `Levels unavailable for ${symbol}; excluded today: ${reason}`,
        );
      }
    }
    this.deps.bus.emit('levels.ready', ready);
    return ready;
  }

  private async levelsFor(
    symbol: string,
    tradeDate: string,
  ): Promise<LevelsSnapshot> {
    const daily = await this.deps.daily.readDaily(
      symbol,
      tradeDate,
      this.config.levels.dailyHistoryCandles,
    );
    const previous = daily[daily.length - 1];
    if (!previous) {
      throw new InsufficientDataError(`${symbol}: no daily candles stored`);
    }

    const { open } = sessionFor(
      new Date(`${previous.tradeDate}T12:00:00+05:30`),
    );
    const intraday = await this.deps.intraday.readRange(
      symbol,
      '5m',
      open,
      new Date(open.getTime() + DAY_MS),
    );
    const atr5 = atrWilder(intraday, rules.atr.period);
    if (atr5 === undefined) {
      throw new InsufficientDataError(
        `${symbol}: ${intraday.length} 5m candles on ${previous.tradeDate}, need ${rules.atr.period}`,
      );
    }
    const snapshot = buildLevelsSnapshot(
      { symbol, tradeDate, daily, atr5 },
      this.config,
      this.deps.cpr,
    );
    const { planRules } = this.deps;
    if (!planRules?.planRank.enabled) return snapshot;
    const pastBreaks = pastBreaksOf(daily, snapshot, planRules);
    return pastBreaks ? { ...snapshot, pastBreaks } : snapshot;
  }

  private openingWindow(): { start: Date; end: Date } {
    const { open } = sessionFor(this.deps.clock.now());
    const width =
      this.config.levels.openingRangeCandles * FIVE_MINUTES * MINUTE_MS;
    return { start: open, end: new Date(open.getTime() + width) };
  }

  /** The candle that closes the opening range (the third 5m candle). */
  private completesOpeningRange(candle: Candle): boolean {
    return candle.end.getTime() === this.openingWindow().end.getTime();
  }

  private async updateOpeningRange(symbol: string): Promise<void> {
    const snapshot = this.snapshots.get(symbol);
    if (!snapshot) return;

    const { start, end } = this.openingWindow();
    const candles = await this.deps.intraday.readRange(
      symbol,
      '5m',
      start,
      end,
    );
    if (candles.some((c) => c.dirty)) {
      this.alert(
        'warn',
        `Opening range for ${symbol} uses unrepaired candles; waiting for the repair`,
      );
      return;
    }

    let updated: LevelsSnapshot;
    try {
      updated = applyOpeningRange(snapshot, candles, this.config);
    } catch (error) {
      if (error instanceof InsufficientDataError) {
        this.alert('error', `Opening range unavailable: ${error.message}`);
        return;
      }
      throw error;
    }
    if (JSON.stringify(updated) === JSON.stringify(snapshot)) return;

    await this.deps.store.save(updated, this.deps.clock.now());
    this.snapshots.set(symbol, updated);
    this.deps.bus.emit('levels.updated', [updated]);
  }

  private alert(level: 'warn' | 'error' | 'critical', message: string): void {
    this.deps.bus.emit('system.alert', { level, message });
  }
}
