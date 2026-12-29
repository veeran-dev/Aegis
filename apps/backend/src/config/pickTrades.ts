import { deepFreeze } from './deepFreeze';

/**
 * Paper trades of the chosen daily picks (docs/picks.md). Switched by
 * PICKS_TRADING, off by default, paper mode only. Limits come from risk.ts and
 * swingRisk.ts; nothing here can loosen them.
 */
export const pickTradesConfig = deepFreeze({
  /** A pick not entered by this time is given up. risk.ts sets the start. */
  enterUntil: '10:00',
  /** Time exits, waiting picks and saves are checked this often. */
  checkEveryMs: 5_000,
  /** The last price of an open trade is saved this often. */
  savePriceEveryMs: 60_000,
  /** Missing circuit limits are asked for again this often. */
  retryCircuitsMs: 60_000,
  /**
   * A held share that opens this far from its last price, without a known split
   * or bonus, is not sold until it has been looked at.
   */
  unexplainedGapPct: 30,
  /**
   * After a pause, news is read from this long before the last price seen: a
   * filing takes a few minutes to be found and scored.
   */
  newsOverlapMs: 10 * 60_000,
  /** Tries to read the filings of the night, and the wait between them. */
  missedNewsAttempts: 5,
  missedNewsRetryMs: 60_000,
});

export type PickTradesConfig = typeof pickTradesConfig;
