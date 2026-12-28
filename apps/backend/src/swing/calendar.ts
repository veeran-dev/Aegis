import { swingConfig } from '../config/swing';

type Calendar = typeof swingConfig.calendar;
const DAY_MS = 86_400_000;

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

export function isSession(
  date: string,
  cal: Calendar = swingConfig.calendar,
): boolean {
  if (date > cal.completeThrough) {
    throw new Error(
      `The holiday list ends on ${cal.completeThrough}. Add NSE's holidays to src/config/swing.ts.`,
    );
  }
  if ((cal.specialSessions as readonly string[]).includes(date)) return true;
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  return (
    weekday !== 0 &&
    weekday !== 6 &&
    !(cal.holidays as readonly string[]).includes(date)
  );
}

/** Expected sessions from `from` to `to`, both included. */
export function sessionsBetween(from: string, to: string): string[] {
  const days: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) if (isSession(d)) days.push(d);
  return days;
}

/** The `count` sessions that end on or before `to`, oldest first. */
export function sessionsEndingAt(to: string, count: number): string[] {
  const days: string[] = [];
  for (let d = to; days.length < count; d = addDays(d, -1)) {
    if (isSession(d)) days.push(d);
  }
  return days.reverse();
}

export function nextSession(date: string): string {
  let next = addDays(date, 1);
  while (!isSession(next)) next = addDays(next, 1);
  return next;
}

export const sameMonth = (a: string, b: string): boolean =>
  a.slice(0, 7) === b.slice(0, 7);

/** The last session of December needs next year's list only for January. */
export function isLastSessionOfMonth(date: string): boolean {
  for (let d = addDays(date, 1); sameMonth(d, date); d = addDays(d, 1)) {
    if (isSession(d)) return false;
  }
  return true;
}
