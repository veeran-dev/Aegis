import type { RulesConfig } from '../../config/rules';
import type { Direction } from '../../shared/direction';
import type { LevelsSnapshot } from '../../types/levels';
import type { SetupCandidate } from '../context';
import type { EvaluationInput } from '../evaluate';
import { computeAtrStop, computeAtrTarget } from './atrPlan';
import {
  computeBigStop,
  computeLevelTarget,
  latestLonger,
  type SetupView,
} from './biggerMove';
import { computeStop, type StopOutcome } from './stop';
import { computeTargets, type Targets } from './targets';

type ExitInput = Pick<
  EvaluationInput,
  'snapshot' | 'window' | 'longerWindow' | 'tickSize'
>;

const atr15Of = (input: ExitInput) =>
  latestLonger(input.snapshot, input.longerWindow)?.atr14;

/** Layer 5 by the plan in force: `atrPlan`, then `biggerMoves`, then S2 to S4. */
export function planStop(
  dir: Direction,
  entry: number,
  candidate: SetupCandidate,
  view: SetupView,
  input: ExitInput,
  config: RulesConfig,
): StopOutcome {
  const { snapshot, tickSize } = input;
  if (config.atrPlan.enabled) {
    return computeAtrStop(
      dir,
      entry,
      candidate.structureStop,
      { atr5: snapshot.atr14, atr15: atr15Of(input) },
      snapshot.ts,
      tickSize,
      config,
    );
  }
  if (config.biggerMoves.enabled) {
    return computeBigStop(
      dir,
      entry,
      candidate.structureStop,
      view.window,
      input.window,
      snapshot.ts,
      tickSize,
      config,
    );
  }
  return computeStop(
    dir,
    entry,
    candidate.structureStop,
    snapshot.atr14,
    tickSize,
    candidate.stopBuffer === undefined ? {} : { buffer: candidate.stopBuffer },
    config,
  );
}

/** Layer 6 by the same plan as the stop. */
export function planTargets(
  dir: Direction,
  entry: number,
  stop: { stop: number; risk: number },
  levels: LevelsSnapshot,
  input: ExitInput,
  config: RulesConfig,
): Targets {
  const { snapshot, tickSize } = input;
  if (config.atrPlan.enabled) {
    return computeAtrTarget(
      dir,
      entry,
      stop,
      atr15Of(input),
      snapshot.ts,
      tickSize,
      config,
    );
  }
  if (config.biggerMoves.enabled) {
    return computeLevelTarget(
      dir,
      entry,
      stop,
      levels,
      input.window,
      snapshot.ts,
      tickSize,
      config,
    );
  }
  return computeTargets(
    dir,
    entry,
    stop.risk,
    levels.zones,
    snapshot.atr14,
    tickSize,
    config,
  );
}
