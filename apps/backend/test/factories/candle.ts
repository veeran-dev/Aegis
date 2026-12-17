import type { Candle } from '../../src/types/candle';

const MINUTE_MS = 60_000;

/** Builds a 5m candle; `at` is the IST start time like "09:15" on 2026-12-17. */
export function candle5m(at: string, overrides: Partial<Candle> = {}): Candle {
  const start = new Date(`2026-12-17T${at}:00.000+05:30`);
  return {
    symbol: 'NSE:TCS',
    timeframe: '5m',
    start,
    end: new Date(start.getTime() + 5 * MINUTE_MS),
    open: 100,
    high: 101,
    low: 99,
    close: 100,
    volume: 10,
    vwapNumerator: 1_000,
    tickCount: 5,
    dirty: false,
    source: 'live',
    ...overrides,
  };
}
