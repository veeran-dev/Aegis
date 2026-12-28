import type { Pool, PoolClient } from 'pg';
import { parsePurpose } from './corporateActions';
import type { DayBars } from './history';
import type { DayRecord, MonthList, SwingStore } from './ports';
import type { AccountState, DailyFile, SwingAction, SwingBar } from './types';

interface PriceRow extends SwingBar {
  day: string;
}

const PRICES = `SELECT trade_date::text AS day, symbol, open, high, low, close,
                       turnover FROM swing_prices`;

export class PgSwingStore implements SwingStore {
  /** `settings` is stored with each list, to know later what produced it. */
  constructor(
    private readonly pool: Pick<Pool, 'query' | 'connect'>,
    private readonly settings: unknown,
  ) {}

  async sessions(from: string, to: string): Promise<Map<string, boolean>> {
    const { rows } = await this.pool.query<{ day: string; traded: boolean }>(
      `SELECT trade_date::text AS day, traded FROM swing_sessions
       WHERE trade_date BETWEEN $1 AND $2`,
      [from, to],
    );
    return new Map(rows.map((r) => [r.day, r.traded]));
  }

  async saveDaily(file: DailyFile): Promise<void> {
    await this.transaction(async (db) => {
      await db.query(
        `INSERT INTO swing_sessions (trade_date, traded, etfs)
         VALUES ($1, TRUE, $2)
         ON CONFLICT (trade_date) DO UPDATE SET traded = TRUE, etfs = $2`,
        [file.date, file.etfs],
      );
      const column = <K extends keyof SwingBar>(key: K) =>
        file.bars.map((b) => b[key]);
      await db.query(
        `INSERT INTO swing_prices
           (trade_date, symbol, open, high, low, close, turnover)
         SELECT $1::date, * FROM unnest($2::text[], $3::float8[], $4::float8[],
                                        $5::float8[], $6::float8[], $7::float8[])
         ON CONFLICT DO NOTHING`,
        [
          file.date,
          column('symbol'),
          column('open'),
          column('high'),
          column('low'),
          column('close'),
          column('turnover'),
        ],
      );
      await db.query(
        `INSERT INTO swing_actions (symbol, ex_date, purpose)
         SELECT * FROM unnest($1::text[], $2::date[], $3::text[])
         ON CONFLICT DO NOTHING`,
        [
          file.actions.map((a) => a.symbol),
          file.actions.map((a) => a.exDate),
          file.actions.map((a) => a.purpose),
        ],
      );
    });
  }

  async saveClosed(date: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO swing_sessions (trade_date, traded) VALUES ($1, FALSE)
       ON CONFLICT DO NOTHING`,
      [date],
    );
  }

  async history(
    to: string,
    count: number,
  ): Promise<{ days: DayBars[]; etfs: Set<string> }> {
    const { rows } = await this.pool.query<{ day: string; etfs: string[] }>(
      `SELECT trade_date::text AS day, etfs FROM swing_sessions
       WHERE traded AND trade_date <= $1 ORDER BY trade_date DESC LIMIT $2`,
      [to, count],
    );
    const dates = rows.map((r) => r.day).reverse();
    const byDay = new Map<string, SwingBar[]>(dates.map((d) => [d, []]));
    if (dates.length > 0) {
      const prices = await this.pool.query<PriceRow>(
        `${PRICES} WHERE trade_date BETWEEN $1 AND $2`,
        [dates[0], dates[dates.length - 1]],
      );
      for (const row of prices.rows) byDay.get(row.day)?.push(row);
    }
    return {
      days: dates.map((date) => ({ date, bars: byDay.get(date) ?? [] })),
      etfs: new Set(rows.flatMap((r) => r.etfs)),
    };
  }

  async day(date: string): Promise<DayBars> {
    const { rows } = await this.pool.query<PriceRow>(
      `${PRICES} WHERE trade_date = $1`,
      [date],
    );
    return { date, bars: rows };
  }

  async actions(from: string, to: string): Promise<SwingAction[]> {
    const { rows } = await this.pool.query<{
      symbol: string;
      day: string;
      purpose: string;
    }>(
      `SELECT symbol, ex_date::text AS day, purpose FROM swing_actions
       WHERE ex_date BETWEEN $1 AND $2 ORDER BY ex_date, symbol, purpose`,
      [from, to],
    );
    return rows.flatMap(({ symbol, day, purpose }) => {
      const parsed = parsePurpose(purpose);
      return parsed ? [{ symbol, exDate: day, purpose, ...parsed }] : [];
    });
  }

  async latestState(): Promise<AccountState | undefined> {
    const { rows } = await this.pool.query<{ state: AccountState }>(
      'SELECT state FROM swing_days ORDER BY trade_date DESC LIMIT 1',
    );
    return rows[0]?.state;
  }

  async saveDay(record: DayRecord): Promise<void> {
    const { state } = record;
    await this.transaction(async (db) => {
      await db.query(
        `INSERT INTO swing_days
           (trade_date, equity, cash, market_close, state, notes)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          state.date,
          state.equity,
          state.cash,
          record.marketClose ?? null,
          JSON.stringify(state),
          record.notes,
        ],
      );
      for (const t of record.closed) {
        await db.query(
          `INSERT INTO swing_trades
             (symbol, quantity, entry_date, entry_price, exit_date, exit_price,
              reason, charges, net_pnl)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            t.symbol,
            t.quantity,
            t.entryDate,
            t.entryPrice,
            t.exitDate,
            t.exitPrice,
            t.reason,
            t.charges,
            t.netPnl,
          ],
        );
      }
      if (record.list) await this.saveList(db, record.list);
    });
  }

  async updateLatest(state: AccountState, list?: MonthList): Promise<void> {
    await this.transaction(async (db) => {
      await db.query('UPDATE swing_days SET state = $2 WHERE trade_date = $1', [
        state.date,
        JSON.stringify(state),
      ]);
      if (list) await this.saveList(db, list);
    });
  }

  private async saveList(db: PoolClient, list: MonthList): Promise<void> {
    await db.query(
      `INSERT INTO swing_lists (signal_date, market, shares, plan, settings)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        list.ranking.date,
        JSON.stringify(list.ranking.market),
        JSON.stringify(list.shares),
        JSON.stringify(list.plan),
        JSON.stringify(this.settings),
      ],
    );
  }

  private async transaction(
    work: (db: PoolClient) => Promise<void>,
  ): Promise<void> {
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await work(db);
      await db.query('COMMIT');
    } catch (error) {
      await db.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      db.release();
    }
  }
}
