import type { Cancel, Clock } from '../clock/clock';
import { istDate, istMinutesOfDay, parseHhmm } from '../clock/ist';

export type ExitReason = 'DAY_SAVED' | 'TIME_LIMIT' | 'NEW_DATE';

export interface AfterCloseExitDeps {
  clock: Clock;
  /** "HH:MM" IST. */
  close: string;
  exitLatest: string;
  checkEveryMs: number;
  /** True while the trading day runs or its results are still being saved. */
  isBusy: () => boolean;
  exit: (reason: ExitReason) => void;
}

/** The market of this IST day has closed. */
export function isAfterClose(now: Date, close: string): boolean {
  return istMinutesOfDay(now) >= parseHhmm(close);
}

/**
 * Asks for one exit after the close, as soon as nothing is being saved. It
 * looks at the wall clock on every check, so a Mac that slept through the
 * close still exits when it wakes, even on the next day.
 */
export function exitAfterClose(deps: AfterCloseExitDeps): Cancel {
  const { clock } = deps;
  const startedOn = istDate(clock.now());
  const reasonNow = (): ExitReason | undefined => {
    const now = clock.now();
    if (istDate(now) !== startedOn) return 'NEW_DATE';
    if (isAfterClose(now, deps.exitLatest)) return 'TIME_LIMIT';
    if (isAfterClose(now, deps.close) && !deps.isBusy()) return 'DAY_SAVED';
    return undefined;
  };
  const cancel = clock.every(deps.checkEveryMs, () => {
    const reason = reasonNow();
    if (!reason) return;
    cancel();
    deps.exit(reason);
  });
  return cancel;
}
