import type { Pool } from 'pg';
import type { TradingMode } from '../types/core';
import type { DailyState, DailyStateStore } from './ports';

interface DailyStateRow {
  trade_date: Date | string;
  starting_capital: string;
  realized_pnl: string;
  trades_taken: number;
  losses_in_a_row: number;
  kill_switch: boolean;
  kill_reason: string | null;
  kill_at: Date | null;
}

/** `daily_state` rows, keyed by trade date and trading mode. */
export class PgDailyStateStore implements DailyStateStore {
  constructor(
    private readonly pool: Pick<Pool, 'query'>,
    private readonly mode: TradingMode,
  ) {}

  async load(tradeDate: string): Promise<DailyState | undefined> {
    const result = await this.pool.query<DailyStateRow>(
      `SELECT trade_date, starting_capital, realized_pnl, trades_taken,
              losses_in_a_row, kill_switch, kill_reason, kill_at
       FROM daily_state WHERE trade_date = $1 AND mode = $2`,
      [tradeDate, this.mode],
    );
    const row = result.rows[0];
    if (!row) return undefined;
    return {
      tradeDate,
      startingCapital: Number(row.starting_capital),
      realizedPnl: Number(row.realized_pnl),
      tradesTaken: row.trades_taken,
      lossesInARow: row.losses_in_a_row,
      killSwitch: row.kill_switch,
      ...(row.kill_reason ? { killReason: row.kill_reason } : {}),
      ...(row.kill_at ? { killAt: row.kill_at } : {}),
    };
  }

  async save(state: DailyState): Promise<void> {
    await this.pool.query(
      `INSERT INTO daily_state
         (trade_date, mode, starting_capital, realized_pnl, trades_taken,
          losses_in_a_row, kill_switch, kill_reason, kill_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (trade_date, mode) DO UPDATE SET
         realized_pnl = EXCLUDED.realized_pnl,
         trades_taken = EXCLUDED.trades_taken,
         losses_in_a_row = EXCLUDED.losses_in_a_row,
         -- the kill switch can be turned on but never off within a day
         kill_switch = daily_state.kill_switch OR EXCLUDED.kill_switch,
         kill_reason = COALESCE(daily_state.kill_reason, EXCLUDED.kill_reason),
         kill_at = COALESCE(daily_state.kill_at, EXCLUDED.kill_at)`,
      [
        state.tradeDate,
        this.mode,
        state.startingCapital,
        state.realizedPnl,
        state.tradesTaken,
        state.lossesInARow,
        state.killSwitch,
        state.killReason ?? null,
        state.killAt?.toISOString() ?? null,
      ],
    );
  }
}
