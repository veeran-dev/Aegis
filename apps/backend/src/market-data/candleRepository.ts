import type { Pool } from 'pg';
import type { Candle } from '../types/candle';
import type { IntradayTimeframe } from '../types/core';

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

export class PgCandleRepository implements CandleRepository {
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
export class MemoryCandleRepository implements CandleRepository {
  private readonly rows = new Map<string, Candle>();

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
