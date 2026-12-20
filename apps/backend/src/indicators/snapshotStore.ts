import type { Pool } from 'pg';
import type { IndicatorSnapshot } from '../types/indicators';

/** Persistence for indicator snapshots. */
export interface SnapshotStore {
  upsert(snapshots: readonly IndicatorSnapshot[]): Promise<void>;
}

const finiteOrNull = (value: number | undefined): number | null =>
  value !== undefined && Number.isFinite(value) ? value : null;

export class PgSnapshotStore implements SnapshotStore {
  constructor(private readonly pool: Pick<Pool, 'query'>) {}

  async upsert(snapshots: readonly IndicatorSnapshot[]): Promise<void> {
    if (snapshots.length === 0) return;
    await this.pool.query(
      `INSERT INTO indicator_snapshots
         (symbol, timeframe, ts, open, high, low, close, volume, vwap, ema9,
          ema20, rsi14, atr14, adx14, vol_sma20, vol_ratio, candle_body_pct,
          ready, dirty)
       SELECT * FROM unnest(
         $1::text[], $2::text[], $3::timestamptz[], $4::numeric[], $5::numeric[],
         $6::numeric[], $7::numeric[], $8::bigint[], $9::numeric[], $10::numeric[],
         $11::numeric[], $12::numeric[], $13::numeric[], $14::numeric[],
         $15::numeric[], $16::numeric[], $17::numeric[],
         $18::boolean[], $19::boolean[]
       )
       ON CONFLICT (symbol, timeframe, ts) DO UPDATE SET
         open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low,
         close = EXCLUDED.close, volume = EXCLUDED.volume, vwap = EXCLUDED.vwap,
         ema9 = EXCLUDED.ema9, ema20 = EXCLUDED.ema20, rsi14 = EXCLUDED.rsi14,
         atr14 = EXCLUDED.atr14, adx14 = EXCLUDED.adx14,
         vol_sma20 = EXCLUDED.vol_sma20,
         vol_ratio = EXCLUDED.vol_ratio,
         candle_body_pct = EXCLUDED.candle_body_pct, ready = EXCLUDED.ready,
         dirty = EXCLUDED.dirty`,
      [
        snapshots.map((s) => s.symbol),
        snapshots.map((s) => s.timeframe),
        snapshots.map((s) => s.ts.toISOString()),
        snapshots.map((s) => s.open),
        snapshots.map((s) => s.high),
        snapshots.map((s) => s.low),
        snapshots.map((s) => s.close),
        snapshots.map((s) => Math.round(s.volume)),
        snapshots.map((s) => finiteOrNull(s.vwap)),
        snapshots.map((s) => finiteOrNull(s.ema9)),
        snapshots.map((s) => finiteOrNull(s.ema20)),
        snapshots.map((s) => finiteOrNull(s.rsi14)),
        snapshots.map((s) => finiteOrNull(s.atr14)),
        snapshots.map((s) => finiteOrNull(s.adx14)),
        snapshots.map((s) => finiteOrNull(s.volSma20)),
        snapshots.map((s) => finiteOrNull(s.volRatio)),
        snapshots.map((s) => finiteOrNull(s.candleBodyPct)),
        snapshots.map((s) => s.ready),
        snapshots.map((s) => s.dirty),
      ],
    );
  }
}
