import type { Candle } from '../../src/types/candle';
import type { IntradayTimeframe } from '../../src/types/core';

const MINUTE_MS = 60_000;
const SESSION_MINUTES = 375;

export interface SessionOptions {
  /** IST trading date, YYYY-MM-DD. */
  date: string;
  timeframe: IntradayTimeframe;
  symbol?: string;
  /** Seeds the deterministic price walk. */
  seed?: number;
  startPrice?: number;
  /** Only the first N candles of the session. */
  count?: number;
}

/** A full deterministic 09:15-15:30 session of candles (pseudo-random walk). */
export function sessionCandles(options: SessionOptions): Candle[] {
  const {
    date,
    timeframe,
    symbol = 'NSE:TCS',
    seed: initialSeed = 1,
    startPrice = 100,
  } = options;
  const minutes = timeframe === '5m' ? 5 : 15;
  const total = Math.min(options.count ?? Infinity, SESSION_MINUTES / minutes);
  const open = new Date(`${date}T09:15:00.000+05:30`).getTime();
  let seed = initialSeed;
  const next = () => {
    seed = (seed * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return seed / 4_294_967_296;
  };

  const candles: Candle[] = [];
  let price = startPrice;
  for (let i = 0; i < total; i += 1) {
    const start = new Date(open + i * minutes * MINUTE_MS);
    const first = price;
    const last = first + (next() - 0.5) * 2;
    const volume = Math.round(1_000 + next() * 4_000);
    const high = Math.max(first, last) + next() * 0.5;
    const low = Math.min(first, last) - next() * 0.5;
    candles.push({
      symbol,
      timeframe,
      start,
      end: new Date(start.getTime() + minutes * MINUTE_MS),
      open: first,
      high,
      low,
      close: last,
      volume,
      vwapNumerator: ((high + low + last) / 3) * volume,
      tickCount: 10,
      dirty: false,
      source: 'live',
    });
    price = last;
  }
  return candles;
}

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
