import type { Pool, PoolClient } from 'pg';
import { istDayStart } from '../clock/ist';
import type { TradingMode } from '../types/core';
import type { Position } from '../types/order';
import type { RuleResult, Signal } from '../types/signal';
import { buildTradeFact, type ExcursionCandle } from './tradeFacts';
import type { TradeFact } from './types';

const DAY_MS = 86_400_000;

interface TradeRow {
  p_id: string;
  signal_id: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  state: Position['state'];
  quantity: number;
  entry_price: string;
  p_stop: string;
  p_t1: string;
  p_t2: string;
  exit_price: string | null;
  exit_reason: Position['exitReason'] | null;
  realized_pnl: string;
  opened_at: Date;
  closed_at: Date | null;
  setup: Signal['setup'];
  entry_type: Signal['entryType'];
  s_entry: string;
  s_stop: string;
  risk_per_share: string;
  s_t1: string;
  s_t2: string;
  size_multiplier: string;
  valid_until: Date;
  news_score: string;
  regime: Signal['regime'];
  rules: RuleResult[];
  rules_version: string;
  s_created: Date;
}

interface CandleRow {
  symbol: string;
  start_ts: Date;
  high: string;
  low: string;
}

const TRADES_SQL = `
  SELECT p.id AS p_id, p.signal_id, p.symbol, p.side, p.state, p.quantity,
         p.entry_price, p.stop_loss AS p_stop, p.t1 AS p_t1, p.t2 AS p_t2,
         p.exit_price, p.exit_reason, p.realized_pnl, p.opened_at, p.closed_at,
         s.setup, s.entry_type, s.entry AS s_entry, s.stop_loss AS s_stop,
         s.risk_per_share, s.t1 AS s_t1, s.t2 AS s_t2, s.size_multiplier,
         s.valid_until, s.news_score, s.regime, s.rules, s.rules_version,
         s.created_at AS s_created
    FROM positions p JOIN signals s ON s.id = p.signal_id
   WHERE p.mode = $1 AND p.state = 'CLOSED' AND p.closed_at IS NOT NULL
     AND p.opened_at >= $2 AND p.opened_at < $3`;

/**
 * Builds trade facts for one trading day from the trading tables (read) and
 * rewrites that day's rows in `analytics.trade_facts` in one transaction, so
 * running it again for the same date replaces the old rows.
 */
export class AnalyticsEtl {
  constructor(private readonly pool: Pick<Pool, 'query' | 'connect'>) {}

  async runDay(date: string, mode: TradingMode): Promise<number> {
    const dayStart = istDayStart(new Date(`${date}T12:00:00+05:30`));
    const dayEnd = new Date(dayStart.getTime() + DAY_MS);
    const rows = (
      await this.pool.query<TradeRow>(TRADES_SQL, [mode, dayStart, dayEnd])
    ).rows;
    const candles = await this.candlesFor(rows, dayStart, dayEnd);

    const facts: TradeFact[] = [];
    for (const row of rows) {
      const fact = buildTradeFact({
        position: toPosition(row),
        signal: toSignal(row),
        mode,
        candles: candles.get(row.symbol) ?? [],
      });
      if (fact) facts.push(fact);
    }
    await this.replace(date, mode, facts);
    return facts.length;
  }

  private async candlesFor(
    rows: readonly TradeRow[],
    from: Date,
    to: Date,
  ): Promise<Map<string, ExcursionCandle[]>> {
    const symbols = [...new Set(rows.map((row) => row.symbol))];
    const bySymbol = new Map<string, ExcursionCandle[]>();
    if (symbols.length === 0) return bySymbol;
    const result = await this.pool.query<CandleRow>(
      `SELECT symbol, start_ts, high, low FROM candles
        WHERE timeframe = '5m' AND symbol = ANY($1) AND start_ts >= $2 AND start_ts < $3`,
      [symbols, from, to],
    );
    for (const row of result.rows) {
      const list = bySymbol.get(row.symbol) ?? [];
      list.push({
        start: row.start_ts,
        high: Number(row.high),
        low: Number(row.low),
      });
      bySymbol.set(row.symbol, list);
    }
    return bySymbol;
  }

  private async replace(
    date: string,
    mode: TradingMode,
    facts: readonly TradeFact[],
  ): Promise<void> {
    const client: PoolClient = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        'DELETE FROM analytics.trade_facts WHERE mode = $1 AND trade_date = $2',
        [mode, date],
      );
      for (const fact of facts) {
        await client.query(
          `INSERT INTO analytics.trade_facts
             (position_id, mode, trade_date, symbol, setup, net_pnl, r_multiple, fact)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            fact.positionId,
            mode,
            date,
            fact.symbol,
            fact.setup,
            fact.netPnl,
            fact.rMultiple,
            JSON.stringify(fact),
          ],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}

function toPosition(row: TradeRow): Position {
  return {
    id: row.p_id,
    signalId: row.signal_id,
    symbol: row.symbol,
    side: row.side,
    state: row.state,
    quantity: row.quantity,
    entryPrice: Number(row.entry_price),
    stopLoss: Number(row.p_stop),
    t1: Number(row.p_t1),
    t2: Number(row.p_t2),
    ...(row.exit_price !== null ? { exitPrice: Number(row.exit_price) } : {}),
    ...(row.exit_reason ? { exitReason: row.exit_reason } : {}),
    realizedPnl: Number(row.realized_pnl),
    openedAt: row.opened_at,
    ...(row.closed_at ? { closedAt: row.closed_at } : {}),
  };
}

function toSignal(row: TradeRow): Signal {
  return {
    id: row.signal_id,
    symbol: row.symbol,
    side: row.side,
    setup: row.setup,
    entryType: row.entry_type,
    entry: Number(row.s_entry),
    stopLoss: Number(row.s_stop),
    riskPerShare: Number(row.risk_per_share),
    t1: Number(row.s_t1),
    t2: Number(row.s_t2),
    sizeMultiplier: Number(row.size_multiplier),
    validUntil: row.valid_until,
    newsScore: Number(row.news_score),
    regime: row.regime,
    rules: row.rules,
    rulesVersion: row.rules_version,
    createdAt: row.s_created,
  };
}
