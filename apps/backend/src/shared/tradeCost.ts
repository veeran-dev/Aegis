import { riskConfig, type RiskConfig } from '../config/risk';
import type { CostRates } from '../config/costs';
import type { Side } from '../types/core';
import type { Position } from '../types/order';
import { computeCharges } from './charges';

export interface CostToRiskInput {
  side: Side;
  entry: number;
  stopLoss: number;
  t2: number;
  quantity: number;
  /** |entry - stop| per share. */
  riskPerShare: number;
}

export interface CostToRisk {
  charges: number;
  risk: number;
  /** Charges as a fraction of the amount at risk (R). */
  ratio: number;
}

/**
 * Round-trip charges against the amount at risk, taking the larger of the T2
 * and stop values as the exit. Undefined when the inputs make no sense.
 */
export function costToRiskOf(
  input: CostToRiskInput,
  rates: CostRates,
): CostToRisk | undefined {
  const { side, entry, stopLoss, t2, quantity } = input;
  const risk = quantity * input.riskPerShare;
  const inputs = [entry, stopLoss, t2, quantity, risk];
  if (!inputs.every((x) => Number.isFinite(x) && x > 0)) return undefined;
  const entryValue = quantity * entry;
  const exitValue = quantity * Math.max(t2, stopLoss);
  const { total } =
    side === 'BUY'
      ? computeCharges(entryValue, exitValue, rates)
      : computeCharges(exitValue, entryValue, rates);
  return { charges: total, risk, ratio: total / risk };
}

/**
 * Round-trip charges of a closed trade. The exit value comes from the profit
 * or loss, so a trade closed in parts is charged on its full exit value;
 * brokerage is counted for one exit order.
 */
export function closedTradeCharges(
  trade: Pick<Position, 'side' | 'entryPrice' | 'quantity' | 'realizedPnl'>,
  rates: CostRates,
): number {
  const entryValue = trade.entryPrice * trade.quantity;
  const { total } =
    trade.side === 'BUY'
      ? computeCharges(entryValue, entryValue + trade.realizedPnl, rates)
      : computeCharges(entryValue - trade.realizedPnl, entryValue, rates);
  return total;
}

export interface MinimumMove {
  /** Closest stop whose risk still covers the charges, in percent of price. */
  stopPct: number;
  /** Target that stop needs for the minimum reward/risk, in percent of price. */
  targetPct: number;
}

/**
 * The smallest stop and target the risk limits allow, for a full-size
 * position. Read-only use of the limits: this never decides an approval.
 */
export function minimumMove(
  rates: CostRates,
  cfg: RiskConfig = riskConfig,
): MinimumMove {
  const value = cfg.capital * cfg.maxPositionValuePct;
  const costFraction = computeCharges(value, value, rates).total / value;
  const stop = Math.max(
    cfg.minStopDistancePct,
    costFraction / cfg.maxCostToRiskR,
  );
  return { stopPct: stop * 100, targetPct: stop * cfg.minRewardRisk * 100 };
}
