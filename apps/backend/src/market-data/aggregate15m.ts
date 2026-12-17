import { marketConfig, type MarketConfig } from '../config/market';
import type { Candle } from '../types/candle';
import { bucketStartFor } from './sessionBuckets';

const MINUTE_MS = 60_000;
const FIVE_MINUTES = 5;
const FIFTEEN_MINUTES = 15;
const CANDLES_PER_15M = FIFTEEN_MINUTES / FIVE_MINUTES;

/** Merges consecutive 5m candles (oldest first) into one 15m candle. */
export function mergeTo15m(candles: readonly Candle[]): Candle {
  const first = candles[0];
  const last = candles[candles.length - 1];
  return {
    symbol: first.symbol,
    timeframe: '15m',
    start: first.start,
    end: new Date(first.start.getTime() + FIFTEEN_MINUTES * MINUTE_MS),
    open: first.open,
    high: Math.max(...candles.map((c) => c.high)),
    low: Math.min(...candles.map((c) => c.low)),
    close: last.close,
    volume: candles.reduce((sum, c) => sum + c.volume, 0),
    vwapNumerator: candles.reduce((sum, c) => sum + c.vwapNumerator, 0),
    tickCount: candles.reduce((sum, c) => sum + c.tickCount, 0),
    dirty: candles.some((c) => c.dirty),
    source: candles.some((c) => c.source === 'backfill') ? 'backfill' : 'live',
  };
}

/**
 * Groups 5m candles (any order, one symbol) into the 15m buckets aligned to
 * 09:15 and returns only the buckets that have all three 5m candles.
 */
export function aggregateComplete15m(
  candles: readonly Candle[],
  config: MarketConfig = marketConfig,
): Candle[] {
  const groups = new Map<number, Candle[]>();
  for (const candle of candles) {
    const key = bucketStartFor(
      candle.start,
      FIFTEEN_MINUTES,
      config,
    )?.getTime();
    if (key === undefined) continue;
    groups.set(key, [...(groups.get(key) ?? []), candle]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, group]) =>
      [...group].sort((a, b) => a.start.getTime() - b.start.getTime()),
    )
    .filter((group) => group.length === CANDLES_PER_15M)
    .map(mergeTo15m);
}

/**
 * Streaming 15m builder: feed closed 5m candles in order; it returns the 15m
 * candle when the third 5m candle of a bucket arrives. A bucket missing a 5m
 * candle (e.g. the symbol had no price yet) produces no 15m candle.
 */
export class FifteenMinuteAggregator {
  private readonly groups = new Map<string, Candle[]>();
  private skipped = 0;

  constructor(private readonly config: MarketConfig = marketConfig) {}

  /** Number of 15m buckets dropped because a 5m candle was missing. */
  skippedBuckets(): number {
    return this.skipped;
  }

  add(candle: Candle): Candle | null {
    const key = bucketStartFor(candle.start, FIFTEEN_MINUTES, this.config);
    if (!key) return null;

    let group = this.groups.get(candle.symbol) ?? [];
    if (group.length > 0 && !sameBucket(group[0], key, this.config)) {
      this.skipped += 1;
      group = [];
    }
    group = [...group, candle];
    this.groups.set(candle.symbol, group);

    const offset = (candle.start.getTime() - key.getTime()) / MINUTE_MS;
    if (offset !== FIFTEEN_MINUTES - FIVE_MINUTES) return null;
    this.groups.delete(candle.symbol);
    if (group.length !== CANDLES_PER_15M) {
      this.skipped += 1;
      return null;
    }
    return mergeTo15m(group);
  }
}

function sameBucket(candle: Candle, key: Date, config: MarketConfig): boolean {
  return (
    bucketStartFor(candle.start, FIFTEEN_MINUTES, config)?.getTime() ===
    key.getTime()
  );
}
