import { deepFreeze } from './deepFreeze';

export const marketConfig = deepFreeze({
  timezone: 'Asia/Kolkata',
  session: { open: '09:15', close: '15:30', lastCandleStart: '15:25' },
  candle: { bucketMinutes: 5, closeGraceMs: 1500 },
  feed: {
    publishIntervalMs: 5_000,
    /** A symbol with no tick for this long is stale. */
    staleAfterMs: 60_000,
  },
  backfill: {
    maxRequestsPerSecond: 3,
    /** Wait after a gap's last bucket closes before asking Kite to repair it. */
    repairDelayMs: 15_000,
    retries: 2,
    retryDelayMs: 5_000,
  },
  /** One full session of 5m candles, so rules can see all of today. */
  indicators: {
    historySize: 75,
    seedDays: 2,
    /**
     * Previous sessions of 5m/15m candles kept for the time-of-day volume
     * baseline (the median volume of each slot, e.g. 11:40). Loading them
     * costs no extra Kite request: the same one request covers more days.
     */
    volumeProfileSessions: 10,
  },
  levels: {
    /** Daily candles loaded per symbol. */
    dailyHistoryCandles: 60,
    /** Below this many daily candles a symbol is excluded for the day. */
    minDailyCandles: 25,
    /** A swing high/low beats this many days on each side. */
    swingSpan: 2,
    /** Levels closer than this fraction of ATR5 merge into one zone. */
    zoneMergeAtrFraction: 0.25,
    /** The opening range is the first N five-minute candles (09:15-09:30). */
    openingRangeCandles: 3,
  },
});

export type MarketConfig = typeof marketConfig;
