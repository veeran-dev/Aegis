import type { Pool } from 'pg';
import type { TradingMode } from '../types/core';
import type { TradeFact } from './types';

export interface FactFilter {
  mode: TradingMode;
  from?: string;
  to?: string;
  symbol?: string;
  setup?: string;
}

/** Reads stored trade facts, oldest close first (streaks need that order). */
export class FactRepository {
  constructor(private readonly pool: Pick<Pool, 'query'>) {}

  async facts(filter: FactFilter): Promise<TradeFact[]> {
    const result = await this.pool.query<{ fact: TradeFact }>(
      `SELECT fact FROM analytics.trade_facts
        WHERE mode = $1
          AND ($2::date IS NULL OR trade_date >= $2)
          AND ($3::date IS NULL OR trade_date <= $3)
          AND ($4::text IS NULL OR symbol = $4)
          AND ($5::text IS NULL OR setup = $5)
        ORDER BY fact->>'closedAt'`,
      [
        filter.mode,
        filter.from ?? null,
        filter.to ?? null,
        filter.symbol ?? null,
        filter.setup ?? null,
      ],
    );
    return result.rows.map((row) => row.fact);
  }
}
