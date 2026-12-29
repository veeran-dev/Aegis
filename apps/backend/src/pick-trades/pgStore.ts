import type { Pool } from 'pg';
import { PgSwingStore } from '../swing/pgStore';
import type { SwingAction } from '../swing/types';
import type { PickTradesStore } from './desk';
import type { PickTrade, PlannedPick } from './types';

/** Column of each field after the key, in order. */
const FIELDS: [column: string, field: keyof PickTrade, type?: string][] = [
  ['company', 'company'],
  ['industry', 'industry'],
  ['place', 'place'],
  ['kind', 'kind'],
  ['side', 'side'],
  ['planned_quantity', 'plannedQuantity'],
  ['stop_pct', 'stopPct'],
  ['target_pct', 'targetPct'],
  ['status', 'status'],
  ['quantity', 'quantity'],
  ['entry_price', 'entryPrice'],
  ['stop_price', 'stopPrice'],
  ['target_price', 'targetPrice'],
  ['entered_at', 'enteredAt'],
  ['exit_by', 'exitBy', 'text'],
  ['exit_price', 'exitPrice'],
  ['exited_at', 'exitedAt'],
  ['exit_reason', 'exitReason'],
  ['gross_pnl', 'grossPnl', 'float8'],
  ['charges', 'charges', 'float8'],
  ['net_pnl', 'netPnl', 'float8'],
  ['last_price', 'lastPrice'],
  ['last_at', 'lastAt'],
  ['closed_on', 'closedOn', 'text'],
  ['note', 'note'],
  ['news', 'news', 'jsonb'],
  ['news_rule', 'newsRule', 'jsonb'],
];
const SELECT = `SELECT trade_date::text AS "tradeDate", symbol, ${FIELDS.map(
  ([column, field, type]) =>
    `${column}${type ? `::${type}` : ''} AS "${field}"`,
).join(', ')} FROM pick_trades`;
const SAVE = `INSERT INTO pick_trades (trade_date, symbol, ${FIELDS.map(
  ([column]) => column,
).join(', ')})
  VALUES ($1, $2, ${FIELDS.map((_, i) => `$${i + 3}`).join(', ')})
  ON CONFLICT (trade_date, symbol) DO UPDATE SET ${FIELDS.map(
    ([column]) => `${column} = EXCLUDED.${column}`,
  ).join(', ')}`;

type Query = Pick<Pool, 'query'>;

/** Empty columns become missing fields. */
const toTrade = (row: Record<string, unknown>): PickTrade =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== null),
  ) as unknown as PickTrade;

export class PgPickTradesStore implements PickTradesStore {
  constructor(private readonly pool: Pool) {}

  async chosen(tradeDate: string): Promise<PlannedPick[]> {
    const { rows } = await this.pool.query<PlannedPick>(
      `SELECT trade_date::text AS "tradeDate", symbol, company, industry, place,
              kind, side, quantity AS "plannedQuantity", stop_pct AS "stopPct",
              target_pct AS "targetPct"
         FROM daily_picks WHERE trade_date = $1 AND choice = 'PICK'
        ORDER BY place`,
      [tradeDate],
    );
    return rows;
  }

  async load(tradeDate: string): Promise<PickTrade[]> {
    const { rows } = await this.pool.query(
      `${SELECT} WHERE trade_date = $1
          OR (trade_date < $1 AND status IN ('WAITING', 'OPEN'))
          OR closed_on = $1
       ORDER BY trade_date DESC, place`,
      [tradeDate],
    );
    return rows.map(toTrade);
  }

  async save(trade: PickTrade): Promise<void> {
    await this.pool.query(SAVE, [
      trade.tradeDate,
      trade.symbol,
      ...FIELDS.map(([, field]) => {
        if (field === 'news') return JSON.stringify(trade.news ?? []);
        if (field === 'newsRule') {
          return trade.newsRule ? JSON.stringify(trade.newsRule) : null;
        }
        return trade[field] ?? null;
      }),
    ]);
  }

  actions(from: string, to: string): Promise<SwingAction[]> {
    return new PgSwingStore(this.pool, undefined).actions(from, to);
  }
}

/** Saved trades of the last days, newest first, for the Daily Picks page. */
export async function recentTrades(pool: Query): Promise<PickTrade[]> {
  const { rows } = await pool.query(
    `${SELECT} ORDER BY trade_date DESC, place LIMIT 100`,
  );
  return rows.map(toTrade);
}

export interface TradeTotals {
  kind: string;
  trades: number;
  won: number;
  charges: number;
  netPnl: number;
  /** Trades the news rule would have ended or left out while it was off. */
  newsTrades: number;
  /** How much better (or worse) they would have done with it, in rupees. */
  newsChange: number;
}

const SHADOW = `news_rule IS NOT NULL AND exit_reason <> 'NEWS'`;

/** Finished paper trades by kind. */
export async function tradeTotals(pool: Query): Promise<TradeTotals[]> {
  const { rows } = await pool.query<TradeTotals>(
    `SELECT kind, count(*)::int AS trades,
            count(*) FILTER (WHERE net_pnl > 0)::int AS won,
            sum(charges)::float8 AS charges, sum(net_pnl)::float8 AS "netPnl",
            count(*) FILTER (WHERE ${SHADOW})::int AS "newsTrades",
            COALESCE(sum(COALESCE((news_rule->>'netPnl')::float8, 0) - net_pnl::float8)
              FILTER (WHERE ${SHADOW}), 0)::float8 AS "newsChange"
       FROM pick_trades WHERE status = 'CLOSED' GROUP BY kind ORDER BY kind`,
  );
  return rows;
}
