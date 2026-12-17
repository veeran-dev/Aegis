import type { Pool } from 'pg';
import { istDate } from '../clock/ist';
import type { Candle, DailyCandle } from '../types/candle';
import type { IntradayTimeframe } from '../types/core';

const MINUTE_MS = 60_000;
const TIMEFRAME_MINUTES: Record<IntradayTimeframe, number> = {
  '5m': 5,
  '15m': 15,
};

const istMidnight = (tradeDate: string): Date =>
  new Date(`${tradeDate}T00:00:00.000+05:30`);

/** Persistence for pipeline candles. */
export interface CandleRepository {
  /**
   * Inserts or replaces candles by `(symbol, timeframe, start)`. A backfilled
   * candle is never overwritten by a live one.
   */
  upsert(candles: readonly Candle[]): Promise<void>;
  /**
   * Clears the dirty flag on live candles in `[from, to)`. Used after a repair
   * confirmed the exchange had no trades there (the flat candle is correct).
   */
  clearDirty(symbol: string, from: Date, to: Date): Promise<void>;
}

/** Read-only access to stored intraday candles (shared-store query interface). */
export interface CandleReader {
  /** Candles with `from <= start < to`, oldest first. */
  readRange(
    symbol: string,
    timeframe: IntradayTimeframe,
    from: Date,
    to: Date,
  ): Promise<Candle[]>;
}

/** Daily candles, stored in `candles` with timeframe '1d'. */
export interface DailyCandleStore {
  upsertDaily(candles: readonly DailyCandle[]): Promise<void>;
  /** Last `limit` trading days strictly before `beforeDate` (YYYY-MM-DD), oldest first. */
  readDaily(
    symbol: string,
    beforeDate: string,
    limit: number,
  ): Promise<DailyCandle[]>;
}

interface StoredCandleRow {
  symbol: string;
  timeframe: IntradayTimeframe;
  start_ts: Date;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
  vwap_numerator: string;
  tick_count: number;
  dirty: boolean;
  source: 'live' | 'backfill';
}

export class PgCandleRepository
  implements CandleRepository, CandleReader, DailyCandleStore
{
  constructor(private readonly pool: Pick<Pool, 'query'>) {}

  async upsert(candles: readonly Candle[]): Promise<void> {
    if (candles.length === 0) return;
    await this.pool.query(
      `INSERT INTO candles
         (symbol, timeframe, start_ts, open, high, low, close, volume,
          vwap_numerator, tick_count, dirty, source)
       SELECT * FROM unnest(
         $1::text[], $2::text[], $3::timestamptz[], $4::numeric[], $5::numeric[],
         $6::numeric[], $7::numeric[], $8::bigint[], $9::numeric[], $10::int[],
         $11::boolean[], $12::text[]
       )
       ON CONFLICT (symbol, timeframe, start_ts) DO UPDATE SET
         open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low,
         close = EXCLUDED.close, volume = EXCLUDED.volume,
         vwap_numerator = EXCLUDED.vwap_numerator,
         tick_count = EXCLUDED.tick_count, dirty = EXCLUDED.dirty,
         source = EXCLUDED.source
       WHERE candles.source <> 'backfill' OR EXCLUDED.source = 'backfill'`,
      [
        candles.map((c) => c.symbol),
        candles.map((c) => c.timeframe),
        candles.map((c) => c.start.toISOString()),
        candles.map((c) => c.open),
        candles.map((c) => c.high),
        candles.map((c) => c.low),
        candles.map((c) => c.close),
        candles.map((c) => Math.round(c.volume)),
        candles.map((c) => c.vwapNumerator),
        candles.map((c) => c.tickCount),
        candles.map((c) => c.dirty),
        candles.map((c) => c.source),
      ],
    );
  }

  async readRange(
    symbol: string,
    timeframe: IntradayTimeframe,
    from: Date,
    to: Date,
  ): Promise<Candle[]> {
    const result = await this.pool.query<StoredCandleRow>(
      `SELECT symbol, timeframe, start_ts, open, high, low, close, volume,
              vwap_numerator, tick_count, dirty, source
       FROM candles
       WHERE symbol = $1 AND timeframe = $2 AND start_ts >= $3 AND start_ts < $4
       ORDER BY start_ts`,
      [symbol, timeframe, from.toISOString(), to.toISOString()],
    );
    return result.rows.map((row) => ({
      symbol: row.symbol,
      timeframe: row.timeframe,
      start: row.start_ts,
      end: new Date(
        row.start_ts.getTime() + TIMEFRAME_MINUTES[row.timeframe] * MINUTE_MS,
      ),
      open: Number(row.open),
      high: Number(row.high),
      low: Number(row.low),
      close: Number(row.close),
      volume: Number(row.volume),
      vwapNumerator: Number(row.vwap_numerator),
      tickCount: row.tick_count,
      dirty: row.dirty,
      source: row.source,
    }));
  }

  async upsertDaily(candles: readonly DailyCandle[]): Promise<void> {
    if (candles.length === 0) return;
    await this.pool.query(
      `INSERT INTO candles
         (symbol, timeframe, start_ts, open, high, low, close, volume,
          vwap_numerator, tick_count, dirty, source)
       SELECT s, '1d', t, o, h, l, c, v, 0, 0, FALSE, 'backfill'
       FROM unnest(
         $1::text[], $2::timestamptz[], $3::numeric[], $4::numeric[],
         $5::numeric[], $6::numeric[], $7::bigint[]
       ) AS d(s, t, o, h, l, c, v)
       ON CONFLICT (symbol, timeframe, start_ts) DO UPDATE SET
         open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low,
         close = EXCLUDED.close, volume = EXCLUDED.volume`,
      [
        candles.map((c) => c.symbol),
        candles.map((c) => istMidnight(c.tradeDate).toISOString()),
        candles.map((c) => c.open),
        candles.map((c) => c.high),
        candles.map((c) => c.low),
        candles.map((c) => c.close),
        candles.map((c) => Math.round(c.volume)),
      ],
    );
  }

  async readDaily(
    symbol: string,
    beforeDate: string,
    limit: number,
  ): Promise<DailyCandle[]> {
    const result = await this.pool.query<StoredCandleRow>(
      `SELECT symbol, timeframe, start_ts, open, high, low, close, volume,
              vwap_numerator, tick_count, dirty, source
       FROM candles
       WHERE symbol = $1 AND timeframe = '1d' AND start_ts < $2
       ORDER BY start_ts DESC
       LIMIT $3`,
      [symbol, istMidnight(beforeDate).toISOString(), limit],
    );
    return result.rows
      .map((row) => ({
        symbol: row.symbol,
        tradeDate: istDate(row.start_ts),
        open: Number(row.open),
        high: Number(row.high),
        low: Number(row.low),
        close: Number(row.close),
        volume: Number(row.volume),
      }))
      .reverse();
  }

  async clearDirty(symbol: string, from: Date, to: Date): Promise<void> {
    await this.pool.query(
      `UPDATE candles SET dirty = FALSE
       WHERE symbol = $1 AND start_ts >= $2 AND start_ts < $3
         AND dirty AND source = 'live'`,
      [symbol, from.toISOString(), to.toISOString()],
    );
  }
}

/** In-memory repository for replay runs and tests. */
export class MemoryCandleRepository
  implements CandleRepository, CandleReader, DailyCandleStore
{
  private readonly rows = new Map<string, Candle>();
  private readonly daily = new Map<string, DailyCandle>();

  async readRange(
    symbol: string,
    timeframe: IntradayTimeframe,
    from: Date,
    to: Date,
  ): Promise<Candle[]> {
    return this.all(timeframe).filter(
      (c) => c.symbol === symbol && c.start >= from && c.start < to,
    );
  }

  async upsertDaily(candles: readonly DailyCandle[]): Promise<void> {
    for (const candle of candles) {
      this.daily.set(`${candle.symbol}|${candle.tradeDate}`, candle);
    }
  }

  async readDaily(
    symbol: string,
    beforeDate: string,
    limit: number,
  ): Promise<DailyCandle[]> {
    return [...this.daily.values()]
      .filter((c) => c.symbol === symbol && c.tradeDate < beforeDate)
      .sort((a, b) => a.tradeDate.localeCompare(b.tradeDate))
      .slice(-limit);
  }

  async upsert(candles: readonly Candle[]): Promise<void> {
    for (const candle of candles) {
      const key = keyOf(candle.symbol, candle.timeframe, candle.start);
      const existing = this.rows.get(key);
      if (existing?.source === 'backfill' && candle.source !== 'backfill') {
        continue;
      }
      this.rows.set(key, candle);
    }
  }

  async clearDirty(symbol: string, from: Date, to: Date): Promise<void> {
    for (const [key, candle] of this.rows) {
      if (
        candle.symbol === symbol &&
        candle.dirty &&
        candle.source === 'live' &&
        candle.start >= from &&
        candle.start < to
      ) {
        this.rows.set(key, { ...candle, dirty: false });
      }
    }
  }

  all(timeframe?: IntradayTimeframe): Candle[] {
    return [...this.rows.values()]
      .filter((c) => timeframe === undefined || c.timeframe === timeframe)
      .sort(
        (a, b) =>
          a.symbol.localeCompare(b.symbol) ||
          a.start.getTime() - b.start.getTime(),
      );
  }
}

function keyOf(symbol: string, timeframe: string, start: Date): string {
  return `${symbol}|${timeframe}|${start.getTime()}`;
}
