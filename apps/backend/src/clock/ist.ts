const IST_OFFSET_MS = 5.5 * 3_600_000;
const DAY_MS = 24 * 3_600_000;

/** ISO-8601 string with the +05:30 offset, e.g. 2026-12-17T09:15:00.000+05:30. */
export function formatIst(date: Date): string {
  return `${new Date(date.getTime() + IST_OFFSET_MS)
    .toISOString()
    .slice(0, -1)}+05:30`;
}

/** IST calendar date, YYYY-MM-DD. */
export function istDate(date: Date): string {
  return formatIst(date).slice(0, 10);
}

/** UTC instant of 00:00 IST on the IST calendar day containing `date`. */
export function istDayStart(date: Date): Date {
  const local = date.getTime() + IST_OFFSET_MS;
  return new Date(Math.floor(local / DAY_MS) * DAY_MS - IST_OFFSET_MS);
}

/** Minutes after midnight for an "HH:MM" string. */
export function parseHhmm(hhmm: string): number {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm);
  if (!match) throw new RangeError(`Invalid HH:MM time: ${hhmm}`);
  return Number(match[1]) * 60 + Number(match[2]);
}

/** Minutes after midnight IST (fractions of a minute are kept). */
export function istMinutesOfDay(date: Date): number {
  const local = date.getTime() + IST_OFFSET_MS;
  return (((local % DAY_MS) + DAY_MS) % DAY_MS) / 60_000;
}
