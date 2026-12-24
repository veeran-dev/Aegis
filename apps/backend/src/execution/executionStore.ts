import type { Pool } from 'pg';
import type { TradingMode } from '../types/core';
import type { Position } from '../types/order';
import type { OpenPositionReader, SignalTagStore } from './executor';

/** Persists tag reservations before broker placement, scoped by trading mode. */
export class PgExecutionStore implements SignalTagStore, OpenPositionReader {
  constructor(
    private readonly pool: Pick<Pool, 'query'>,
    private readonly mode: TradingMode,
    private readonly waitForSignals: () => Promise<void>,
  ) {}

  async loadTags(): Promise<Array<{ signalId: string; shortId: string }>> {
    const result = await this.pool.query<{ id: string; short_id: string }>(
      `SELECT id, short_id FROM signals WHERE mode = $1 AND short_id IS NOT NULL`,
      [this.mode],
    );
    return result.rows.map((row) => ({
      signalId: row.id,
      shortId: row.short_id,
    }));
  }

  async reserveTag(signalId: string, shortId: string): Promise<void> {
    await this.waitForSignals();
    const result = await this.pool.query<{ id: string }>(
      `UPDATE signals SET short_id = $1
       WHERE id = $2 AND mode = $3 AND (short_id IS NULL OR short_id = $1)
       RETURNING id`,
      [shortId, signalId, this.mode],
    );
    if (result.rows.length !== 1)
      throw new Error(`Could not reserve order tag for signal ${signalId}`);
  }

  async loadOpen(): Promise<Position[]> {
    const result = await this.pool.query<{
      id: string;
      signal_id: string;
      setup: Position['setup'] | null;
      symbol: string;
      side: Position['side'];
      state: Position['state'];
      quantity: number;
      entry_price: string;
      stop_loss: string;
      t1: string;
      t2: string;
      realized_pnl: string;
      opened_at: Date;
    }>(
      `SELECT p.id, p.signal_id, s.setup, p.symbol, p.side, p.state,
              p.quantity, p.entry_price, p.stop_loss, p.t1, p.t2,
              p.realized_pnl, p.opened_at
       FROM positions p
       LEFT JOIN signals s ON s.id = p.signal_id AND s.mode = p.mode
       WHERE p.mode = $1 AND p.closed_at IS NULL
         AND p.state IN ('ENTRY_PENDING', 'OPEN_FULL', 'OPEN_HALF_BE')`,
      [this.mode],
    );
    return result.rows.map((row) => ({
      id: row.id,
      signalId: row.signal_id,
      ...(row.setup ? { setup: row.setup } : {}),
      symbol: row.symbol,
      side: row.side,
      state: row.state,
      quantity: row.quantity,
      entryPrice: Number(row.entry_price),
      stopLoss: Number(row.stop_loss),
      t1: Number(row.t1),
      t2: Number(row.t2),
      realizedPnl: Number(row.realized_pnl),
      openedAt: row.opened_at,
    }));
  }
}
