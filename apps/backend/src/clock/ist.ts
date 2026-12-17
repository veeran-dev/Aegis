const IST_OFFSET_MS = 5.5 * 3_600_000;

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
