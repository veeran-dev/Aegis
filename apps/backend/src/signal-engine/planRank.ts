import { riskConfig } from '../config/risk';
import { rules, type RulesConfig } from '../config/rules';
import { ratesFor } from '../shared/charges';
import { intradayProfit } from '../shared/plannedProfit';
import type { LevelsSnapshot } from '../types/levels';
import type { PlanRank, StockPlan } from '../types/plan';

export interface RankInput {
  plan: StockPlan;
  levels: LevelsSnapshot;
  /** The stock's position in the scanner's list, best first. */
  scannerPlace: number;
}

interface Row {
  plan: StockPlan;
  scannerPlace: number;
  rank: Omit<PlanRank, 'place' | 'verdict'>;
}

/** Average result of all past breaks on the list, in percent. */
function listAverage(inputs: readonly RankInput[]): number {
  let sum = 0;
  let count = 0;
  for (const { plan, levels } of inputs) {
    if (plan.reason || !levels.pastBreaks) continue;
    sum += levels.pastBreaks.meanPct * levels.pastBreaks.breaks;
    count += levels.pastBreaks.breaks;
  }
  return count === 0 ? 0 : sum / count;
}

/**
 * Puts the day's planned stocks in order. Every stock gets the same money, so
 * the table compares like with like: the best `morningPlan.maxTrades` are the
 * picks, the next ones are reserves, and a stock whose planned profit is too
 * small is rejected. Stocks without a plan come last, unranked. Pure.
 */
export function rankPlans(
  inputs: readonly RankInput[],
  config: RulesConfig = rules,
): StockPlan[] {
  const { by, budget, minProfit, slippagePct, priorBreaks } = config.planRank;
  const picks = config.morningPlan.maxTrades;
  const cap = riskConfig.capital * riskConfig.maxPositionValuePct;
  const share = Math.min(budget / picks, cap);
  const average = listAverage(inputs);

  const rows: Row[] = [];
  const unplanned: StockPlan[] = [];
  for (const { plan, levels, scannerPlace } of inputs) {
    const side = plan.sides[0];
    if (plan.reason || !side) {
      unplanned.push(plan);
      continue;
    }
    const price = levels.pdc;
    const distance = Math.abs(side.target - side.level);
    const quantity = Math.floor(share / price);
    const value = quantity * price;
    // Charges at the target; the side of the trade is not known yet.
    const profit = intradayProfit(
      { side: 'BUY', price, quantity, distance, slippagePct },
      ratesFor(levels.tradeDate),
    );
    const costs = quantity * distance - profit;
    const past = levels.pastBreaks;
    const breaks = past?.breaks ?? 0;
    // Few past breaks prove little: they are pulled towards the list's average.
    const meanPct =
      ((past?.meanPct ?? 0) * breaks + average * priorBreaks) /
      Math.max(1, breaks + priorBreaks);
    const reason =
      quantity === 0
        ? `one share costs more than ₹${Math.round(share)}`
        : profit < minProfit
        ? `planned profit is under ₹${minProfit}`
        : undefined;
    rows.push({
      plan,
      scannerPlace,
      rank: {
        price,
        movePct: (distance / price) * 100,
        quantity,
        profit,
        ...(by === 'EXPECTED'
          ? { expected: (meanPct / 100) * value - costs, breaks }
          : {}),
        sizeMultiplier: share / cap,
        ...(reason ? { reason } : {}),
      },
    });
  }

  const better = (a: Row, b: Row): number => {
    if (by === 'SCANNER') return 0;
    return by === 'EXPECTED'
      ? (b.rank.expected ?? 0) - (a.rank.expected ?? 0)
      : b.rank.profit - a.rank.profit;
  };
  rows.sort(
    (a, b) =>
      Number(a.rank.reason !== undefined) -
        Number(b.rank.reason !== undefined) ||
      better(a, b) ||
      a.scannerPlace - b.scannerPlace,
  );
  return [
    ...rows.map(
      ({ plan, rank }, i): StockPlan => ({
        ...plan,
        rank: {
          ...rank,
          place: i + 1,
          verdict: rank.reason ? 'REJECTED' : i < picks ? 'PICK' : 'RESERVE',
        },
      }),
    ),
    ...unplanned,
  ];
}
