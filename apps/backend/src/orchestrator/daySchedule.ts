import type { Cancel, Clock } from '../clock/clock';
import { istDayStart, parseHhmm } from '../clock/ist';

export interface DayTimes {
  /** "HH:MM" IST: every position is exited at market. */
  squareOff: string;
  /** "HH:MM" IST: the session ends and the day is wound down. */
  close: string;
}

export interface DayHandlers {
  onSquareOff(): void;
  onClose(): void;
}

const MINUTE_MS = 60_000;

/**
 * Schedules today's square-off and close on the injected Clock. A time that
 * has already passed when the day starts is skipped, never fired late (a late
 * start must not trigger a square-off by itself). Returns a cancel function.
 */
export function scheduleDay(
  clock: Clock,
  times: DayTimes,
  handlers: DayHandlers,
): Cancel {
  const now = clock.now().getTime();
  const dayStart = istDayStart(clock.now()).getTime();
  const cancels: Cancel[] = [];
  const at = (hhmm: string, fn: () => void): void => {
    const delay = dayStart + parseHhmm(hhmm) * MINUTE_MS - now;
    if (delay > 0) cancels.push(clock.after(delay, fn));
  };
  at(times.squareOff, handlers.onSquareOff);
  at(times.close, handlers.onClose);
  return () => cancels.forEach((cancel) => cancel());
}
