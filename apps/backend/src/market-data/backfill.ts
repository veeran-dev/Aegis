import { describeError } from '../shared/describeError';
import type { CandleRepaired } from '../types/candle';
import type { Candle } from '../types/candle';
import type { Cancel, Clock } from '../clock/clock';
import { marketConfig, type MarketConfig } from '../config/market';
import type { AlertLevel } from '../types/core';
import type { AppLogger } from '../logger/appLogger';
import { aggregateComplete15m } from './aggregate15m';
import type { GapWindow } from './candleBuilder';
import type { CandleRepository } from './candleRepository';
import { bucketStartFor, sessionFor } from './sessionBuckets';
import type { CandleReader } from './candleRepository';
import { RateLimiter } from './rateLimiter';

const MINUTE_MS = 60_000;

export interface MinuteBar {
  /** Start of the minute. */
  start: Date;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** Source of 1-minute history (Kite historical API in production). */
export interface HistoricalSource {
  /** Minute bars with `from <= start < to`. */
  minuteBars(symbol: string, from: Date, to: Date): Promise<MinuteBar[]>;
}

export type HistoryInterval = 'minute' | '5minute' | '15minute' | 'day';

/** Bars of any interval; `MinuteBar` is the shared bar shape. */
export interface HistoryBarSource {
  /** Bars with `from <= start < to`, oldest first. */
  bars(
    symbol: string,
    interval: HistoryInterval,
    from: Date,
    to: Date,
  ): Promise<MinuteBar[]>;
}

export interface RepairRange {
  from: Date;
  to: Date;
}

/**
 * Widens a gap to whole 15-minute buckets inside the session, so both the 5m
 * and the 15m candles overlapping it can be rebuilt. Null if the gap is
 * entirely outside the session.
 */
export function repairRangeFor(
  gap: GapWindow,
  config: MarketConfig = marketConfig,
): RepairRange | null {
  const { open, close } = sessionFor(gap.from, config);
  const from = Math.max(gap.from.getTime(), open.getTime());
  const to = Math.min(gap.to.getTime(), close.getTime() - 1);
  if (to < from) return null;
  const start = bucketStartFor(new Date(from), 15, config);
  const last = bucketStartFor(new Date(to), 15, config);
  if (!start || !last) return null;
  return {
    from: start,
    to: new Date(last.getTime() + 15 * MINUTE_MS),
  };
}

/**
 * Builds 5m candles from 1-minute bars. Only buckets that ended at or before
 * `completeBefore` are returned. VWAP numerators use the typical price of each
 * minute because tick-level prices are not available.
 */
export function candlesFromMinuteBars(
  symbol: string,
  bars: readonly MinuteBar[],
  completeBefore: Date,
  config: MarketConfig = marketConfig,
): Candle[] {
  const width = config.candle.bucketMinutes * MINUTE_MS;
  const buckets = new Map<number, MinuteBar[]>();
  for (const bar of bars) {
    const start = bucketStartFor(
      bar.start,
      config.candle.bucketMinutes,
      config,
    )?.getTime();
    if (start === undefined || start + width > completeBefore.getTime()) {
      continue;
    }
    buckets.set(start, [...(buckets.get(start) ?? []), bar]);
  }

  return [...buckets.entries()]
    .sort(([a], [b]) => a - b)
    .map(([start, group]) => {
      const sorted = [...group].sort(
        (a, b) => a.start.getTime() - b.start.getTime(),
      );
      return {
        symbol,
        timeframe: '5m' as const,
        start: new Date(start),
        end: new Date(start + width),
        open: sorted[0].open,
        high: Math.max(...sorted.map((b) => b.high)),
        low: Math.min(...sorted.map((b) => b.low)),
        close: sorted[sorted.length - 1].close,
        volume: sorted.reduce((sum, b) => sum + b.volume, 0),
        vwapNumerator: sorted.reduce(
          (sum, b) => sum + ((b.high + b.low + b.close) / 3) * b.volume,
          0,
        ),
        tickCount: 0,
        dirty: false,
        source: 'backfill' as const,
      };
    });
}

/**
 * Gaps in one symbol's 5m candles for the session of `day`, up to `until`:
 * buckets that are missing or still dirty, merged into contiguous windows.
 * Only buckets that have fully ended by `until` are considered.
 */
export function findCandleGaps(
  candles: readonly Pick<Candle, 'start' | 'dirty' | 'timeframe'>[],
  day: Date,
  until: Date,
  config: MarketConfig = marketConfig,
): GapWindow[] {
  const { open, close } = sessionFor(day, config);
  const width = config.candle.bucketMinutes * MINUTE_MS;
  const end = Math.min(until.getTime(), close.getTime());
  const good = new Set(
    candles
      .filter((c) => c.timeframe === '5m' && !c.dirty)
      .map((c) => c.start.getTime()),
  );
  const gaps: GapWindow[] = [];
  let current: { from: number; to: number } | undefined;
  for (let start = open.getTime(); start + width <= end; start += width) {
    if (good.has(start)) {
      if (current)
        gaps.push({ from: new Date(current.from), to: new Date(current.to) });
      current = undefined;
      continue;
    }
    if (current) current.to = start + width;
    else current = { from: start, to: start + width };
  }
  if (current)
    gaps.push({ from: new Date(current.from), to: new Date(current.to) });
  return gaps;
}

export interface SweepResult {
  symbol: string;
  gaps: number;
  buckets: number;
}

export interface BackfillDeps {
  clock: Clock;
  source: HistoricalSource;
  repository: CandleRepository;
  emitRepaired: (event: CandleRepaired) => void;
  alert: (level: AlertLevel, message: string) => void;
  logger: AppLogger;
  config?: MarketConfig;
  /** Waits between Kite calls; defaults to a Clock timer. */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Repairs dirty candles. Repairs run one at a time, after the last affected
 * bucket has closed, at most `maxRequestsPerSecond` Kite calls per second,
 * and are retried on failure. Never throws into the caller.
 */
export class CandleBackfiller {
  private readonly config: MarketConfig;
  private chain: Promise<void> = Promise.resolve();
  private readonly timers = new Set<Cancel>();
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly limiter: RateLimiter;

  constructor(private readonly deps: BackfillDeps) {
    this.config = deps.config ?? marketConfig;
    this.sleep =
      deps.sleep ??
      ((ms) =>
        new Promise<void>((resolve) => {
          deps.clock.after(ms, resolve);
        }));
    this.limiter = new RateLimiter(
      deps.clock,
      this.config.backfill.maxRequestsPerSecond,
      this.sleep,
    );
  }

  /** Schedules a repair of every symbol for `gap`. */
  scheduleRepair(symbols: readonly string[], gap: GapWindow): void {
    const range = repairRangeFor(gap, this.config);
    if (!range) return;
    const lastBucketEnd = bucketStartFor(
      gap.to,
      this.config.candle.bucketMinutes,
      this.config,
    );
    const readyAt = lastBucketEnd
      ? lastBucketEnd.getTime() +
        this.config.candle.bucketMinutes * MINUTE_MS +
        this.config.candle.closeGraceMs +
        this.config.backfill.repairDelayMs
      : this.deps.clock.now().getTime();
    const delay = Math.max(0, readyAt - this.deps.clock.now().getTime());

    const cancel = this.deps.clock.after(delay, () => {
      this.timers.delete(cancel);
      for (const symbol of symbols) {
        this.chain = this.chain.then(() => this.repair(symbol, range));
      }
    });
    this.timers.add(cancel);
  }

  /**
   * Finds missing or dirty 5m candles for `day` (up to `until`) and repairs
   * them now, one symbol at a time. Used after the close so every session is
   * stored complete even if the app was stopped or a repair failed earlier.
   */
  async sweep(
    reader: CandleReader,
    symbols: readonly string[],
    day: Date,
    until: Date,
  ): Promise<SweepResult[]> {
    const { open, close } = sessionFor(day, this.config);
    const results: SweepResult[] = [];
    for (const symbol of symbols) {
      try {
        const candles = await reader.readRange(symbol, '5m', open, close);
        const gaps = findCandleGaps(candles, day, until, this.config);
        const width = this.config.candle.bucketMinutes * MINUTE_MS;
        results.push({
          symbol,
          gaps: gaps.length,
          buckets: gaps.reduce(
            (n, g) => n + (g.to.getTime() - g.from.getTime()) / width,
            0,
          ),
        });
        for (const gap of gaps) {
          const range = repairRangeFor(
            { from: gap.from, to: new Date(gap.to.getTime() - 1) },
            this.config,
          );
          if (!range) continue;
          this.chain = this.chain.then(() => this.repair(symbol, range));
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        this.deps.logger.warn('Candle sweep could not read candles', {
          symbol,
          reason,
        });
      }
    }
    await this.chain;
    return results;
  }

  /** Cancels repairs that have not started yet. */
  stop(): void {
    for (const cancel of this.timers) cancel();
    this.timers.clear();
  }

  /** Resolves when all repairs started so far have finished. */
  async settle(): Promise<void> {
    await this.chain;
  }

  private async repair(symbol: string, range: RepairRange): Promise<void> {
    const { retries, retryDelayMs } = this.config.backfill;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      try {
        await this.repairOnce(symbol, range);
        return;
      } catch (error) {
        const reason = describeError(error);
        this.deps.logger.warn('Candle repair attempt failed', {
          symbol,
          attempt: attempt + 1,
          reason,
        });
        if (attempt === retries) {
          this.deps.alert(
            'error',
            `Candle repair failed for ${symbol} after ${
              attempt + 1
            } attempts: ${reason}`,
          );
          return;
        }
        await this.sleep(retryDelayMs);
      }
    }
  }

  private async repairOnce(symbol: string, range: RepairRange): Promise<void> {
    await this.limiter.acquire();
    const now = this.deps.clock.now();
    const bars = await this.deps.source.minuteBars(
      symbol,
      range.from,
      range.to,
    );
    const candles5 = candlesFromMinuteBars(symbol, bars, now, this.config);
    if (candles5.length === 0) {
      throw new Error('historical source returned no completed candles');
    }
    const candles15 = aggregateComplete15m(candles5, this.config);
    // Only buckets that had already ended are covered; later ones are still live.
    const currentBucket = bucketStartFor(
      now,
      this.config.candle.bucketMinutes,
      this.config,
    );
    const coveredTo =
      currentBucket && currentBucket.getTime() < range.to.getTime()
        ? currentBucket
        : range.to;
    await this.deps.repository.upsert([...candles5, ...candles15]);
    await this.deps.repository.clearDirty(symbol, range.from, coveredTo);
    this.deps.emitRepaired({ symbol, from: range.from, to: coveredTo });
  }
}
