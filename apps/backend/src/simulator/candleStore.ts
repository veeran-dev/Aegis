import type { Pool } from 'pg';
import { formatIst } from '../clock/ist';
import {
  candleDayConfig,
  CandleDays,
  type CandleBar,
  type CandleFile,
} from './candleDays';
import type { DaySource } from './daySource';

const DAY_MS = 86_400_000;
/** Rows per INSERT. */
const BATCH = 10_000;

type SymbolCandles = CandleFile[string];
type Timeframe = '1m' | '1d';

export interface DateRange {
  from: string;
  to: string;
}

const addDays = (date: string, days: number): string =>
  new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);

/**
 * What is still missing of `wanted` when `stored` is already there. One symbol
 * is saved in one step without gaps, so its first and last day are enough.
 */
export function missingRanges(
  wanted: DateRange,
  stored: DateRange | undefined,
): DateRange[] {
  if (!stored) return [wanted];
  const ranges = [
    { from: wanted.from, to: addDays(stored.from, -1) },
    { from: addDays(stored.to, 1), to: wanted.to },
  ];
  return ranges.filter((r) => r.from <= r.to);
}

/**
 * Downloaded candles in the `sim_candles` table. Only the simulator uses that
 * table; live and paper records are never touched.
 */
export class CandleStore {
  constructor(private readonly pool: Pool) {}

  /** First and last stored day of 1-minute candles, by symbol. */
  async stored(): Promise<Map<string, DateRange>> {
    const { rows } = await this.pool.query<{
      symbol: string;
      first: Date;
      last: Date;
    }>(
      `SELECT symbol, min(start_ts) AS first, max(start_ts) AS last
       FROM sim_candles WHERE timeframe = '1m' GROUP BY symbol`,
    );
    return new Map(
      rows.map((r) => [
        r.symbol,
        {
          from: formatIst(r.first).slice(0, 10),
          to: formatIst(r.last).slice(0, 10),
        },
      ]),
    );
  }

  /** Saves everything of one symbol, or nothing if it is interrupted. */
  async save(symbol: string, candles: SymbolCandles): Promise<number> {
    const minutes = Object.entries(candles.min).flatMap(([date, bars]) =>
      bars.map((bar) => ({ start: `${date}T${bar[0]}:00+05:30`, bar })),
    );
    const daily = candles.daily.map((bar) => ({
      start: `${bar[0]}T00:00:00+05:30`,
      bar,
    }));
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const write = async (
        timeframe: Timeframe,
        rows: ReadonlyArray<{ start: string; bar: CandleBar }>,
      ) => {
        for (let i = 0; i < rows.length; i += BATCH) {
          const part = rows.slice(i, i + BATCH);
          await client.query(
            `INSERT INTO sim_candles
               (symbol, timeframe, start_ts, open, high, low, close, volume)
             SELECT $1, $2, * FROM unnest($3::timestamptz[], $4::numeric[],
               $5::numeric[], $6::numeric[], $7::numeric[], $8::bigint[])
             ON CONFLICT (symbol, timeframe, start_ts) DO UPDATE SET
               open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low,
               close = EXCLUDED.close, volume = EXCLUDED.volume`,
            [
              symbol,
              timeframe,
              part.map((r) => r.start),
              ...([1, 2, 3, 4] as const).map((k) => part.map((r) => r.bar[k])),
              part.map((r) => Math.round(r.bar[5])),
            ],
          );
        }
      };
      await write('1d', daily);
      await write('1m', minutes);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return minutes.length;
  }

  /** All stored candles, read one symbol at a time to keep memory low. */
  async readAll(): Promise<CandleFile> {
    const { rows } = await this.pool.query<{ symbol: string }>(
      'SELECT DISTINCT symbol FROM sim_candles ORDER BY symbol',
    );
    const file: CandleFile = {};
    for (const { symbol } of rows) file[symbol] = await this.read(symbol);
    return file;
  }

  private async read(symbol: string): Promise<SymbolCandles> {
    const { rows } = await this.pool.query<{
      timeframe: Timeframe;
      day: string;
      time: string;
      open: number;
      high: number;
      low: number;
      close: number;
      volume: number;
    }>(
      `SELECT timeframe,
              to_char(start_ts AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS day,
              to_char(start_ts AT TIME ZONE 'Asia/Kolkata', 'HH24:MI') AS time,
              open::float8, high::float8, low::float8, close::float8,
              volume::float8
       FROM sim_candles WHERE symbol = $1 ORDER BY start_ts`,
      [symbol],
    );
    const candles: SymbolCandles = { min: {}, daily: [] };
    for (const r of rows) {
      const prices = [r.open, r.high, r.low, r.close, r.volume] as const;
      if (r.timeframe === '1d') candles.daily.push([r.day, ...prices]);
      else (candles.min[r.day] ??= []).push([r.time, ...prices]);
    }
    return candles;
  }
}

/** Days replayed from the `sim_candles` table; read again when it changed. */
export function storedCandleDays(pool: Pool): DaySource {
  const store = new CandleStore(pool);
  let cached: { key: string; days: CandleDays } | undefined;
  const days = async (): Promise<CandleDays> => {
    const key = JSON.stringify([...(await store.stored())]);
    if (cached?.key !== key) {
      cached = { key, days: new CandleDays(await store.readAll()) };
    }
    return cached.days;
  };
  return {
    config: candleDayConfig,
    list: async () => (await days()).list(),
    load: async (date, stocks) => (await days()).load(date, stocks),
  };
}
