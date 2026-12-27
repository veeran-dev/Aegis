import type { CandleBar, CandleFile } from '../../src/simulator/candleDays';

/** The last `count` weekdays up to and including `date`, oldest first. */
export function lastDays(date: string, count: number): string[] {
  const days: string[] = [];
  for (let at = Date.parse(date); days.length < count; at -= 86_400_000) {
    const day = new Date(at);
    if (day.getUTCDay() % 6 !== 0) days.unshift(day.toISOString().slice(0, 10));
  }
  return days;
}

/** Full 1-minute sessions up to `date` for the stocks and Nifty 50, with a gentle wave. */
export function candleFile(
  date: string,
  stocks: readonly string[],
  sessions: number,
): CandleFile {
  const session = (base: number): CandleBar[] =>
    Array.from({ length: 375 }, (_, i): CandleBar => {
      const minute = 9 * 60 + 15 + i;
      const time = `${String(Math.floor(minute / 60)).padStart(
        2,
        '0',
      )}:${String(minute % 60).padStart(2, '0')}`;
      const price = (at: number) =>
        Math.round(base * (1 + Math.sin(at / 40) * 0.01) * 20) / 20;
      const [open, close] = [price(i), price(i + 1)];
      return [
        time,
        open,
        Math.max(open, close),
        Math.min(open, close),
        close,
        1_000 + (i % 7) * 100,
      ];
    });
  return Object.fromEntries(
    ['NSE:NIFTY 50', ...stocks].map((symbol, i) => {
      const base = i === 0 ? 24_000 : 100 * i;
      return [
        symbol,
        {
          min: Object.fromEntries(
            lastDays(date, sessions).map((day) => [day, session(base)]),
          ),
          daily: lastDays(date, 60).map((day, d): CandleBar => {
            const close = base * (1 + Math.sin(d / 3) * 0.01);
            return [day, close, close * 1.01, close * 0.99, close, 400_000];
          }),
        },
      ];
    }),
  );
}
