import { deepFreeze } from './deepFreeze';

export type MarketProtection =
  | { readonly mode: 'AUTO' }
  | { readonly mode: 'PERCENT'; readonly value: number };

export function marketProtectionValue(protection: MarketProtection): number {
  if (protection.mode === 'AUTO') return -1;
  if (
    protection.mode !== 'PERCENT' ||
    !Number.isFinite(protection.value) ||
    protection.value <= 0 ||
    protection.value > 10
  ) {
    throw new Error('market protection percent must be in (0, 10]');
  }
  return protection.value;
}

export const executionConfig = deepFreeze({
  marketProtection: { mode: 'AUTO' } as MarketProtection,
  /** Paper-only approximation of Zerodha's published equity AUTO bands. */
  paperAutoProtection: {
    lowPriceExclusive: 100,
    midPriceInclusive: 500,
    lowPercent: 2,
    midPercent: 1,
    highPercent: 0.5,
  },
  /** Entry stop orders are SL (stop-limit): limit this far beyond the trigger. */
  entryProtectionPct: 0.001,
  /** Retries of the protective stop before the position is closed at market. */
  stopPlacement: { retries: 2, retryDelayMs: 500 },
  reconcileIntervalMs: 60_000,
  /** `pnl.updated` is emitted at most this often. */
  pnlMinIntervalMs: 1_000,
  /** Broker order calls per second (Kite allows 10). */
  brokerMaxRequestsPerSecond: 8,
  /** Positions must be flat this many minutes after the square-off time. */
  flatDeadlineMinutes: 5,
  /**
   * After T1 the stop moves to entry plus the actual round-trip charges of the
   * shares left, plus this fraction of the price for slippage (rules M3).
   */
  breakevenSlippagePct: 0.0005,
  /**
   * With a very close T1 that could land at or beyond the current price, so
   * the breakeven stop is never further than this fraction of the way to T1.
   */
  breakevenMaxT1Frac: 0.5,
  paper: {
    /** Adverse fill slippage for market and stop-market orders, in ticks. */
    slippageTicks: 1,
    /** Fraction of the remaining quantity filled per match (1 = all at once). */
    fillFraction: 1,
  },
});

export type ExecutionConfig = typeof executionConfig;
