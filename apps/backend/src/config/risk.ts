import { deepFreeze } from './deepFreeze';

/**
 * Risk limits. HUMAN-EDITED ONLY: code (and coding agents) must never change
 * or loosen these values. The numbers below are the README's sample defaults
 * and are placeholders until the owner sets real limits.
 */
export const riskConfig = deepFreeze({
  /** Starting capital for the day, in rupees. */
  capital: 1_000_000,
  riskPerTradePct: 0.01,
  maxPositionValuePct: 0.25,
  /** Reject a trade whose estimated round-trip charges exceed this fraction of its risk (R). 0.15 = 15% of R. */
  maxCostToRiskR: 0.15,
  /** Required margin per rupee of position value (MIS leverage assumption). */
  marginFactor: 0.2,
  maxOpenPositions: 2,
  maxTradesPerDay: 5,
  dailyLossLimitPct: 0.02,
  maxLossesInARow: 3,
  entryWindow: { start: '09:30', end: '14:45' },
  minStopDistancePct: 0.003,
  maxStopDistancePct: 0.015,
  minRewardRisk: 1.5,
  maxEntryDeviationPct: 0.005,
  maxSpreadPct: 0.001,
  /** Visible depth on the side we trade against must be at least this multiple of the quantity. */
  depthMultiple: 3,
  circuitBufferPct: 0.02,
  signalFreshCandles: 1,
  symbolCooldownMinutes: 15,
  highImpactNewsLookbackMinutes: 30,
  /** Feed DOWN for this long with open positions trips the kill switch. */
  feedDownKillSwitchSeconds: 60,
  /** Repeated broker rejections that trip the kill switch. */
  maxBrokerRejections: 3,
});

export type RiskConfig = typeof riskConfig;
