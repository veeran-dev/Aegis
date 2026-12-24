import type { RiskConfig } from '../config/risk';
import type { AccountState } from '../types/risk';
import type { Signal } from '../types/signal';
import { capitalLeft, type Holdings } from './portfolio';

export interface SizeBreakdown {
  /** Final quantity: the smallest of the four caps (0 if any cap is 0). */
  quantity: number;
  byRisk: number;
  byValue: number;
  byMargin: number;
  byCapital: number;
  /** Per-share loss used for sizing: |entry - stop|, never the signal's own claim. */
  riskPerShare: number;
}

const floorSafe = (value: number): number =>
  Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;

/**
 * Position size: the smallest of what the risk budget, the maximum position
 * value, the available margin and the capital still free allow.
 *
 *   byRisk   = floor(capital x riskPct x sizeMultiplier / riskPerShare)
 *   byValue  = floor(capital x maxPositionValuePct x sizeMultiplier / entry)
 *   byMargin = floor(availableMargin / (entry x marginFactor))
 *   byCapital = floor(capital not yet used by other trades / entry)
 *
 * The multiplier scales the value cap too: with tight intraday stops that cap is
 * the one that binds, so scaling the risk budget alone would not reduce the size.
 *
 * The per-share risk is recomputed from entry and stop, and the size
 * multiplier is clamped to [0, 1], so no signal can enlarge its own size.
 */
export function positionSize(
  signal: Pick<Signal, 'entry' | 'stopLoss' | 'sizeMultiplier'>,
  account: Holdings & Pick<AccountState, 'availableMargin'>,
  cfg: RiskConfig,
): SizeBreakdown {
  const riskPerShare = Math.abs(signal.entry - signal.stopLoss);
  const multiplier = Math.min(1, Math.max(0, signal.sizeMultiplier));
  const byRisk = floorSafe(
    (account.capital * cfg.riskPerTradePct * multiplier) / riskPerShare,
  );
  const byValue = floorSafe(
    (account.capital * cfg.maxPositionValuePct * multiplier) / signal.entry,
  );
  const byMargin = floorSafe(
    account.availableMargin / (signal.entry * cfg.marginFactor),
  );
  const byCapital = floorSafe(capitalLeft(account) / signal.entry);
  return {
    quantity: Math.min(byRisk, byValue, byMargin, byCapital),
    byRisk,
    byValue,
    byMargin,
    byCapital,
    riskPerShare,
  };
}
