import type { SetupName } from '../types/signal';

const PRACTICE_SETUPS: ReadonlySet<SetupName> = new Set([
  'PRACTICE_GAP',
  'PRACTICE_ORB',
]);

/** Setups that only exist in practice mode (paper trading). */
export const isPracticeSetup = (setup: SetupName | undefined): boolean =>
  setup !== undefined && PRACTICE_SETUPS.has(setup);
