import { deepFreeze } from './deepFreeze';

/**
 * Limits of the swing paper account. HUMAN-EDITED ONLY, like risk.ts: code
 * (and coding agents) must never loosen these values. Intraday keeps using
 * risk.ts and never reads this file.
 */
export const swingRiskConfig = deepFreeze({
  maxOpenPositions: 10,
  /** Largest value of one position when it is bought, as a part of the account. */
  maxPositionValuePct: 0.1,
  /** Largest loss at the stop, as a part of the account. */
  riskPerTradePct: 0.02,
  /** Emergency stop below the buying price. A gap can still lose more. */
  emergencyStopPct: 0.2,
  /** Buying stops when the account closes this far below its peak, until `--resume`. */
  pauseBuyingDrawdownPct: 0.2,
  /** Shares on NSE's ASM or GSM list are not bought. */
  skipSurveillance: true,
});

export type SwingRiskConfig = typeof swingRiskConfig;
