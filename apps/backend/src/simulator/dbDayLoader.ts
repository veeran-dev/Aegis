import type { Pool } from 'pg';
import { istDayStart } from '../clock/ist';
import { instrumentConfig } from '../config/instruments';
import { PgCandleRepository } from '../market-data/candleRepository';
import {
  tickEventFromRow,
  type StoredTickRow,
} from '../market-data/storedTick';
import type { Candle, DailyCandle } from '../types/candle';
import type { SimDayData } from './dayData';
import { PackedTicksBuilder } from './packedTicks';

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
/** Daily candles: enough for levels (EMA20, ATR) and the scanner averages. */
const DAILY_LIMIT = 120;
/** Calendar days of earlier 5m/15m candles: indicator seed and volume baseline. */
const INTRADAY_LOOKBACK_DAYS = 21;
/** A date/instrument needs at least this many ticks to be offered. */
const MIN_TICKS = 500;

export interface SimDayOption {
  date: string;
  instruments: Array<{ symbol: string; ticks: number }>;
}

type Query = Pick<Pool, 'query'>;

/**
 * Dates and instruments that have enough recorded ticks to simulate. Stocks
 * streamed only for the paper trades of the daily picks are left out: the
 * scanner did not choose them, so the intraday rules never traded them.
 */
export async function listSimDays(pool: Query): Promise<SimDayOption[]> {
  const result = await pool.query<{ d: string; instrument: string; n: string }>(
    `SELECT d::text AS d, instrument, n FROM (
       SELECT (exchange_timestamp AT TIME ZONE 'Asia/Kolkata')::date AS d,
              instrument, count(*) AS n
       FROM market_ticks
       WHERE exchange_timestamp IS NOT NULL
       GROUP BY 1, 2
       HAVING count(*) >= $1) days
     WHERE NOT EXISTS (
             SELECT 1 FROM pick_trades p
             WHERE 'NSE:' || p.symbol = instrument AND p.trade_date <= d
               AND (p.status = 'OPEN' OR d <= COALESCE(p.closed_on, p.trade_date)))
        OR EXISTS (
             SELECT 1 FROM watchlist w
             WHERE w.trade_date = d AND w.symbol = instrument AND w.selected)
     ORDER BY d DESC, instrument`,
    [MIN_TICKS],
  );
  const byDate = new Map<string, SimDayOption>();
  for (const row of result.rows) {
    const day = byDate.get(row.d) ?? { date: row.d, instruments: [] };
    day.instruments.push({ symbol: row.instrument, ticks: Number(row.n) });
    byDate.set(row.d, day);
  }
  return [...byDate.values()];
}

/** Decodes rows one by one, skipping those that cannot be replayed. */
function* replayable(rows: ReadonlyArray<StoredTickRow & { id: unknown }>) {
  for (const row of rows) {
    const event = tickEventFromRow(row);
    if (event) yield { id: Number(row.id), event };
  }
}

/**
 * Loads one day for the simulator: the recorded ticks of `date` (09:00 to
 * 15:30, as `npm run replay` does), daily candles before it and the 5m/15m
 * candles of the previous days. Reads only; candles of `date` itself are not
 * loaded, the simulation rebuilds them from the ticks.
 */
export async function loadSimDay(
  pool: Query,
  date: string,
  stocks: readonly string[],
): Promise<SimDayData> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error(`Invalid date ${date}`);
  }
  const instruments = [
    ...new Set([...stocks, instrumentConfig.indexSymbol]),
  ].sort();
  const dayStart = istDayStart(new Date(`${date}T12:00:00.000+05:30`));
  const from = new Date(dayStart.getTime() + 9 * 60 * MINUTE_MS);
  const to = new Date(dayStart.getTime() + (15 * 60 + 30) * MINUTE_MS);
  const dayEnd = new Date(dayStart.getTime() + DAY_MS);

  // One instrument at a time, packed at once: a day has over 500,000 ticks,
  // which as objects need more memory than Node allows by default.
  const packed = new PackedTicksBuilder();
  for (const instrument of instruments) {
    const { rows } = await pool.query<StoredTickRow & { id: string | number }>(
      `SELECT id, received_at, exchange_timestamp, instrument, instrument_token,
            last_price, market_data
     FROM market_ticks
     WHERE instrument = $1
       AND received_at >= $2 AND received_at < $3
       AND exchange_timestamp >= $4 AND exchange_timestamp < $5
     ORDER BY exchange_timestamp, received_at, id`,
      [instrument, dayStart, dayEnd, from, to],
    );
    packed.addInstrument(replayable(rows));
  }
  const ticks = packed.build();

  const candles = new PgCandleRepository(pool);
  const daily: DailyCandle[] = [];
  const intraday: Candle[] = [];
  const seedFrom = new Date(
    dayStart.getTime() - INTRADAY_LOOKBACK_DAYS * DAY_MS,
  );
  for (const symbol of instruments) {
    daily.push(...(await candles.readDaily(symbol, date, DAILY_LIMIT)));
    for (const timeframe of ['5m', '15m'] as const) {
      intraday.push(
        ...(await candles.readRange(symbol, timeframe, seedFrom, dayStart)),
      );
    }
  }
  return { date, instruments, ticks, daily, intraday };
}
