import type { Pool } from 'pg';
import type { OpenPick, PicksStore } from './ports';
import type { Fundamentals, Pick, PickResult, PicksRun } from './types';

/** Column of each stored field, in order. */
const COLUMNS: [column: string, value: (p: Pick) => unknown][] = [
  ['symbol', (p) => p.symbol],
  ['place', (p) => p.place],
  ['company', (p) => p.company],
  ['industry', (p) => p.industry],
  ['kind', (p) => p.kind],
  ['side', (p) => p.side],
  ['choice', (p) => p.choice],
  ['choice_reason', (p) => p.choiceReason ?? null],
  ['close', (p) => p.close],
  ['target_price', (p) => p.targetPrice],
  ['likely_price', (p) => p.likelyPrice],
  ['stop_price', (p) => p.stopPrice],
  ['target_pct', (p) => p.targetPct],
  ['likely_pct', (p) => p.likelyPct],
  ['stop_pct', (p) => p.stopPct],
  ['predicted_pct', (p) => p.predictedPct],
  ['predicted_net_pct', (p) => p.predictedNetPct],
  ['target_rate', (p) => p.record.targetRate],
  ['quantity', (p) => p.quantity],
  ['profit_at_target', (p) => p.profitAtTarget],
  ['profit_at_likely', (p) => p.profitAtLikely],
  ['loss_at_stop', (p) => p.lossAtStop],
  ['reason', (p) => p.reason],
  ['news', (p) => JSON.stringify(p.news)],
  ['fundamentals', (p) => p.fundamentals && JSON.stringify(p.fundamentals)],
  ['ai', (p) => p.ai && JSON.stringify(p.ai)],
  [
    'detail',
    (p) =>
      JSON.stringify({
        atrPct: p.atrPct,
        drivers: p.drivers,
        record: p.record,
      }),
  ],
];

const INSERT = `INSERT INTO daily_picks (trade_date, ${COLUMNS.map(
  ([name]) => name,
).join(', ')}) VALUES ($1, ${COLUMNS.map((_, i) => `$${i + 2}`).join(', ')})`;

export class PgPicksStore implements PicksStore {
  constructor(private readonly pool: Database) {}

  async save(run: PicksRun, settings: unknown): Promise<void> {
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query('DELETE FROM daily_pick_runs WHERE trade_date = $1', [
        run.tradeDate,
      ]);
      await db.query(
        `INSERT INTO daily_pick_runs
           (trade_date, signal_date, market, budget, pool_size, models, notes, settings)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          run.tradeDate,
          run.signalDate,
          JSON.stringify(run.market),
          run.budget,
          run.poolSize,
          JSON.stringify(run.models),
          run.notes,
          JSON.stringify(settings),
        ],
      );
      for (const p of run.picks) {
        await db.query(INSERT, [
          run.tradeDate,
          ...COLUMNS.map(([, value]) => value(p) ?? null),
        ]);
      }
      await db.query('COMMIT');
    } catch (error) {
      await db.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      db.release();
    }
  }

  /** When the list of that session was made. */
  async savedAt(tradeDate: string): Promise<Date | undefined> {
    const { rows } = await this.pool.query<{ at: Date }>(
      'SELECT created_at AS at FROM daily_pick_runs WHERE trade_date = $1',
      [tradeDate],
    );
    return rows[0]?.at;
  }

  async openPicks(): Promise<OpenPick[]> {
    const { rows } = await this.pool.query<OpenPick>(
      `SELECT r.signal_date::text AS "signalDate",
              p.trade_date::text AS "tradeDate", p.symbol, p.kind, p.side,
              p.stop_pct AS "stopPct", p.target_pct AS "targetPct"
         FROM daily_picks p JOIN daily_pick_runs r USING (trade_date)
        WHERE p.outcome IS NULL ORDER BY p.trade_date, p.place`,
    );
    return rows;
  }

  /** Lists saved before `asOf` existed count from their own evening. */
  async fundamentals(
    symbol: string,
    since: string,
  ): Promise<Fundamentals | undefined> {
    const { rows } = await this.pool.query<{
      fundamentals: Fundamentals;
      asOf: string;
    }>(
      `SELECT fundamentals, as_of AS "asOf" FROM (
         SELECT p.fundamentals,
                COALESCE(p.fundamentals->>'asOf', r.signal_date::text) AS as_of
           FROM daily_picks p JOIN daily_pick_runs r USING (trade_date)
          WHERE p.symbol = $1 AND p.fundamentals IS NOT NULL
            AND NOT p.fundamentals ? 'missing') saved
        WHERE as_of >= $2 ORDER BY as_of DESC LIMIT 1`,
      [symbol, since],
    );
    return rows[0] && { ...rows[0].fundamentals, asOf: rows[0].asOf };
  }

  async saveResults(results: readonly PickResult[]): Promise<void> {
    for (const r of results) {
      await this.pool.query(
        `UPDATE daily_picks
            SET outcome = $3, exit_date = $4, entry_price = $5, move_pct = $6,
                net_pct = $7, best_pct = $8
          WHERE trade_date = $1 AND symbol = $2`,
        [
          r.tradeDate,
          r.symbol,
          r.outcome,
          r.exitDate,
          r.entryPrice,
          r.movePct,
          r.netPct,
          r.bestPct,
        ],
      );
    }
  }
}

type Database = globalThis.Pick<Pool, 'query' | 'connect'>;

/** One stored day as the screen shows it. Undefined when there is none. */
export async function loadDay(
  pool: globalThis.Pick<Pool, 'query'>,
  date?: string,
): Promise<object | undefined> {
  const { rows } = await pool.query(
    `SELECT trade_date::text AS "tradeDate", signal_date::text AS "signalDate",
            market, budget::float8 AS budget, pool_size AS "poolSize", models,
            notes, created_at AS "createdAt"
       FROM daily_pick_runs WHERE $1::date IS NULL OR trade_date = $1
      ORDER BY trade_date DESC LIMIT 1`,
    [date ?? null],
  );
  const run = rows[0];
  if (!run) return undefined;
  const picks = await pool.query(
    `SELECT place, symbol, company, industry, kind, side, choice,
            choice_reason AS "choiceReason", close,
            target_price AS "targetPrice", likely_price AS "likelyPrice",
            stop_price AS "stopPrice", target_pct AS "targetPct",
            likely_pct AS "likelyPct", stop_pct AS "stopPct",
            predicted_pct AS "predictedPct",
            predicted_net_pct AS "predictedNetPct",
            target_rate AS "targetRate", quantity,
            profit_at_target::float8 AS "profitAtTarget",
            profit_at_likely::float8 AS "profitAtLikely",
            loss_at_stop::float8 AS "lossAtStop", reason, news, fundamentals,
            ai, detail, outcome, exit_date::text AS "exitDate",
            entry_price AS "entryPrice", move_pct AS "movePct",
            net_pct AS "netPct", best_pct AS "bestPct"
       FROM daily_picks WHERE trade_date = $1 ORDER BY place`,
    [run.tradeDate],
  );
  return { ...run, picks: picks.rows };
}

export async function loadDates(
  pool: globalThis.Pick<Pool, 'query'>,
): Promise<string[]> {
  const { rows } = await pool.query<{ day: string }>(
    `SELECT trade_date::text AS day FROM daily_pick_runs
      ORDER BY trade_date DESC LIMIT 250`,
  );
  return rows.map((r) => r.day);
}

/**
 * How finished picks did, split so that each part of the layer can be judged:
 * chosen or not, intraday or swing, and what the AI said.
 */
export async function loadScorecard(
  pool: globalThis.Pick<Pool, 'query'>,
): Promise<object[]> {
  const line = (label: string, where: string) =>
    `SELECT '${label}' AS label, count(*)::int AS picks,
            avg((net_pct > 0)::int)::float8 AS "winRate",
            avg((outcome = 'TARGET')::int)::float8 AS "targetRate",
            avg(target_rate)::float8 AS "promisedRate",
            avg((best_pct >= likely_pct)::int)::float8 AS "likelyRate",
            avg(net_pct)::float8 AS "netPct"
       FROM daily_picks WHERE outcome IS NOT NULL AND ${where}`;
  const { rows } = await pool.query(
    [
      line('Chosen picks', "choice = 'PICK'"),
      line('Reserves and rejected', "choice <> 'PICK'"),
      line('Intraday', "kind = 'INTRADAY'"),
      line('Swing', "kind = 'SWING'"),
      line('AI agreed', "ai->>'verdict' = 'AGREE'"),
      line('AI was careful', "ai->>'verdict' = 'CAUTION'"),
      line('AI said avoid', "ai->>'verdict' = 'AVOID'"),
    ].join(' UNION ALL '),
  );
  return rows;
}
