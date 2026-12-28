import { istDate } from '../../clock/ist';
import { riskConfig } from '../../config/risk';
import { ratesFor } from '../../shared/charges';
import type { Direction } from '../../shared/direction';
import { costToRiskOf } from '../../shared/tradeCost';
import type { RuleResult } from '../../types/signal';
import { fmt, rule } from '../rule';

/** Whether the charges fit the risk manager's limit for this exact plan. */
export function chargesRule(
  id: string,
  dir: Direction,
  entry: number,
  stop: { stop: number; risk: number },
  target: number,
  at: Date,
): RuleResult {
  const cost = costToRiskOf(
    {
      side: dir.side,
      entry,
      stopLoss: stop.stop,
      t2: target,
      // The ratio does not depend on the size, so one full position is enough.
      quantity: (riskConfig.capital * riskConfig.maxPositionValuePct) / entry,
      riskPerShare: stop.risk,
    },
    ratesFor(istDate(at)),
  );
  return rule(
    id,
    cost !== undefined && cost.ratio <= riskConfig.maxCostToRiskR,
    `charges ${fmt(cost?.ratio ?? Number.NaN)}R <= ${
      riskConfig.maxCostToRiskR
    }R`,
  );
}
