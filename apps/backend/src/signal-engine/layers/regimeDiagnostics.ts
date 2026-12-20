import { rules, type RulesConfig } from '../../config/rules';
import type { RegimeDiagnostics } from '../../types/market-regime';

export interface RegimeDiagnosticsInput {
  adx14: number | undefined;
  ema9SlopePct: number | undefined;
  currentAtrPct: number;
  previousAtrPcts: readonly number[];
}

/** Observe-only diagnostics; these values do not change the active regime. */
export function regimeDiagnostics(
  input: RegimeDiagnosticsInput,
  config: RulesConfig = rules,
): RegimeDiagnostics {
  const adx14 = finite(input.adx14);
  const ema9SlopePct = finite(input.ema9SlopePct);
  const previous = input.previousAtrPcts
    .filter((value) => Number.isFinite(value) && value > 0)
    .slice(-config.regime.volatilityLookback15m)
    .sort((left, right) => left - right);

  let volatility: RegimeDiagnostics['volatility'] = 'UNKNOWN';
  const currentAtrPct = input.currentAtrPct;
  if (
    Number.isFinite(currentAtrPct) &&
    currentAtrPct > 0 &&
    previous.length === config.regime.volatilityLookback15m
  ) {
    const middle = Math.floor(previous.length / 2);
    const median =
      previous.length % 2 === 0
        ? (previous[middle - 1] + previous[middle]) / 2
        : previous[middle];
    const ratio = currentAtrPct / median;
    volatility =
      ratio <= config.regime.lowVolatilityRatio
        ? 'LOW'
        : ratio >= config.regime.highVolatilityRatio
        ? 'HIGH'
        : 'NORMAL';
  }

  return {
    ...(adx14 === undefined ? {} : { adx14 }),
    ...(ema9SlopePct === undefined ? {} : { ema9SlopePct }),
    trendStrength:
      adx14 === undefined
        ? 'UNKNOWN'
        : adx14 >= config.regime.adxTrendMin
        ? 'TRENDING'
        : 'RANGING',
    volatility,
  };
}

function finite(value: number | undefined): number | undefined {
  return value !== undefined && Number.isFinite(value) ? value : undefined;
}
