import type { Pool } from 'pg';
import type { LevelsSnapshot } from '../types/levels';

/** Persistence for the day's levels (one row per symbol and trade date). */
export interface LevelsStore {
  save(snapshot: LevelsSnapshot, at: Date): Promise<void>;
}

export class PgLevelsStore implements LevelsStore {
  constructor(private readonly pool: Pick<Pool, 'query'>) {}

  async save(snapshot: LevelsSnapshot, at: Date): Promise<void> {
    await this.pool.query(
      `INSERT INTO levels_daily (symbol, trade_date, day_type, snapshot, updated_at)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (symbol, trade_date) DO UPDATE SET
         day_type = EXCLUDED.day_type,
         snapshot = EXCLUDED.snapshot,
         updated_at = EXCLUDED.updated_at`,
      [
        snapshot.symbol,
        snapshot.tradeDate,
        snapshot.dayType,
        JSON.stringify(snapshot),
        at.toISOString(),
      ],
    );
  }
}
