export type TrendStrength = 'TRENDING' | 'RANGING' | 'UNKNOWN';
export type VolatilityRegime = 'LOW' | 'NORMAL' | 'HIGH' | 'UNKNOWN';

/** Diagnostic context only; it does not change signal eligibility or sizing. */
export interface RegimeDiagnostics {
  adx14?: number;
  ema9SlopePct?: number;
  trendStrength: TrendStrength;
  volatility: VolatilityRegime;
}
