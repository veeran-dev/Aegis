import 'dotenv/config';
import { writeFileSync } from 'node:fs';
import { Pool } from 'pg';
import { instrumentConfig } from '../src/config/instruments';
import { PgCandleRepository } from '../src/market-data/candleRepository';
import {
  buildScorecard,
  formatScorecard,
  formatSummary,
  type DayScorecard,
  type ScorecardCandidate,
} from '../src/scanner/scorecard';
import type { DailyCandle } from '../src/types/candle';

// Scanner scorecard: how did the day's picks move compared with the whole
// universe? Needs the day's daily candles, which the system stores the next
// morning (pre-market), so run it for yesterday or earlier. Read-only.
//
//   npm run scanner:scorecard -- --date 2026-12-22
//   npm run scanner:scorecard -- --from 2026-12-15 --to 2026-12-31 [--mode paper] [--out card.json]

const USAGE =
  'usage: npm run scanner:scorecard -- (--date YYYY-MM-DD | --from YYYY-MM-DD [--to YYYY-MM-DD]) ' +
  '[--mode paper] [--out file.json]';

interface WatchlistRow {
  symbol: string;
  selected: boolean;
  rank: number | null;
  score: string;
  rel_volume: string | null;
  avg_range_pct: string | null;
  gap_pct: string | null;
  news_score: string;
  sector: string | null;
  excluded_reason: string | null;
  skipped_reason: string | null;
}

const isDate = (value: string | undefined): value is string =>
  value !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(value);

const num = (value: string | null): number | undefined =>
  value === null ? undefined : Number(value);

function nextDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

function parseArgs(argv: string[]): Map<string, string> {
  const args = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (!key?.startsWith('--') || value === undefined) {
      throw new Error(`${USAGE}\nUnexpected argument: ${key ?? ''}`);
    }
    args.set(key.slice(2), value);
  }
  return args;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const date = args.get('date');
  const from = args.get('from') ?? date;
  const to = args.get('to') ?? date ?? from;
  if (!isDate(from) || !isDate(to)) throw new Error(USAGE);
  const mode = args.get('mode') ?? process.env.TRADING_MODE ?? 'paper';

  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is not set');
  const pool = new Pool({
    connectionString,
    max: 2,
    // Every transaction is read-only: this tool cannot write to the DB.
    options: '-c default_transaction_read_only=on',
  });
  const candles = new PgCandleRepository(pool);
  const cards: DayScorecard[] = [];
  try {
    const days = await pool.query<{ d: string }>(
      `SELECT DISTINCT trade_date::text AS d FROM watchlist
       WHERE mode = $1 AND trade_date BETWEEN $2 AND $3 ORDER BY 1`,
      [mode, from, to],
    );
    if (days.rows.length === 0) {
      throw new Error(
        `No scanner decisions (mode ${mode}) between ${from} and ${to}`,
      );
    }
    for (const { d } of days.rows) {
      const rows = await pool.query<WatchlistRow>(
        `SELECT symbol, selected, rank, score, rel_volume, avg_range_pct, gap_pct,
                news_score, sector, excluded_reason, skipped_reason
         FROM watchlist WHERE trade_date = $1 AND mode = $2`,
        [d, mode],
      );
      const candidates: ScorecardCandidate[] = rows.rows.map((r) => ({
        symbol: r.symbol,
        selected: r.selected,
        ...(r.rank !== null ? { rank: r.rank } : {}),
        score: Number(r.score),
        ...(num(r.rel_volume) !== undefined
          ? { relVolume: num(r.rel_volume) }
          : {}),
        ...(num(r.avg_range_pct) !== undefined
          ? { avgRangePct: num(r.avg_range_pct) }
          : {}),
        ...(num(r.gap_pct) !== undefined ? { gapPct: num(r.gap_pct) } : {}),
        newsScore: Number(r.news_score),
        ...(r.sector ? { sector: r.sector } : {}),
        ...(r.excluded_reason ? { excludedReason: r.excluded_reason } : {}),
        ...(r.skipped_reason ? { skippedReason: r.skipped_reason } : {}),
      }));
      const daily = new Map<string, DailyCandle[]>();
      for (const c of candidates) {
        daily.set(c.symbol, await candles.readDaily(c.symbol, nextDay(d), 16));
      }
      const indexDaily = await candles.readDaily(
        instrumentConfig.indexSymbol,
        nextDay(d),
        2,
      );
      try {
        const card = buildScorecard({ date: d, candidates, daily, indexDaily });
        cards.push(card);
        process.stdout.write(`${formatScorecard(card)}\n\n`);
      } catch (error) {
        process.stdout.write(
          `${d}: skipped (${
            error instanceof Error ? error.message : String(error)
          }; ` + 'daily candles are stored the next morning)\n\n',
        );
      }
    }
  } finally {
    await pool.end();
  }
  if (cards.length > 1) process.stdout.write(`${formatSummary(cards)}\n`);
  const out = args.get('out');
  if (out) {
    writeFileSync(out, JSON.stringify(cards, null, 2));
    process.stdout.write(`Wrote ${out}\n`);
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    `scanner:scorecard failed: ${
      error instanceof Error ? error.message : String(error)
    }\n`,
  );
  process.exit(2);
});
