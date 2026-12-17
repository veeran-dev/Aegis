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
  indicators: { historySize: 50, seedDays: 2 },
});

export type MarketConfig = typeof marketConfig;
