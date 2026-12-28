import { riskConfig } from '../config/risk';
import { rules, type RulesConfig } from '../config/rules';
import { ratesFor } from './charges';
import { minimumMove } from './tradeCost';

/** Absorbs floating-point noise on a value of exactly the limit. */
const EPSILON = 1e-9;

/**
 * Stop and target distance of the morning plan for a price, from the usual
 * daily move, or why the stock cannot be planned. Pure.
 */
export function planDistances(
  price: number,
  atrDaily: number,
  tradeDate: string,
  config: RulesConfig = rules,
): { stop: number; target: number } | { reason: string } {
  const p = config.morningPlan;
  const least =
    (minimumMove(ratesFor(tradeDate)).stopPct / 100) * p.minStopMargin * price;
  const stop = Math.max(p.stopAtrDaily * atrDaily, least);
  const target = p.targetAtrDaily * atrDaily;
  const pct = (x: number) => `${((x / price) * 100).toFixed(2)}%`;
  if (!(stop / price <= riskConfig.maxStopDistancePct + EPSILON)) {
    return {
      reason: `stop ${pct(stop)} is wider than ${
        riskConfig.maxStopDistancePct * 100
      }%`,
    };
  }
  if (!(target >= riskConfig.minRewardRisk * stop - EPSILON)) {
    return {
      reason: `usual daily move ${pct(atrDaily)} is too small: target ${pct(
        target,
      )} for a ${pct(stop)} stop`,
    };
  }
  return { stop, target };
}
