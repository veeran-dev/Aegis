import type { Allowed, StockContext } from '../../src/signal-engine/context';
import type { EvaluationInput } from '../../src/signal-engine/evaluate';
import { allowedDirections } from '../../src/signal-engine/layers/regime';
import type { LevelsSnapshot } from '../../src/types/levels';

/** The StockContext that `evaluateStock` would hand to the setup rules. */
export function contextFrom(
  input: EvaluationInput,
  overrides: Partial<StockContext> = {},
): StockContext {
  const regime = input.regime ?? 'TREND_UP';
  const allowed: Allowed = allowedDirections(regime, input.newsScore);
  return {
    symbol: input.symbol,
    now: input.snapshot.ts,
    candle: input.snapshot,
    window: input.window,
    levels: input.levels as LevelsSnapshot,
    tickSize: input.tickSize,
    newsScore: input.newsScore,
    bias: input.bias,
    regime,
    allowed,
    ...overrides,
  };
}
