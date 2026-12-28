import type { SetupName } from '../types/signal';
import { isPracticeSetup } from './practice';

/**
 * Whether only the stop, the targets, news and the 15:15 square-off close a
 * position (no VWAP exit, time stop or trailing, which are sized for tight
 * stops). True for practice trades and for trades with one target for the
 * whole position (T1 = T2), which is how `biggerMoves` and `atrPlan` plan them. Read from the
 * stored prices, so it still holds after a restart.
 */
export const hasFixedExits = (position: {
  setup?: SetupName;
  t1: number;
  t2: number;
}): boolean => isPracticeSetup(position.setup) || position.t1 === position.t2;
