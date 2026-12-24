import 'dotenv/config';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from 'pg';
import { inPlayPlan as plan } from '../src/research/plan';
import {
  formatSlippage,
  roundTripPct,
  type Book,
  type SlippageSample,
} from '../src/research/slippage';

// Test 2 of docs/research/stocks-in-play.md: what a round trip costs at the
// bid and ask prices Aegis recorded. The database is opened read-only.
//
//   npm run research:slippage

const DATA_DIR = join(__dirname, '../data/research');

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is not set');
  const pool = new Pool({
    connectionString,
    max: 1,
    options: '-c default_transaction_read_only=on',
  });
  const samples: SlippageSample[] = [];
  try {
    const days = await pool.query<{ day: string }>(
      `SELECT DISTINCT to_char(received_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS day
       FROM market_ticks ORDER BY 1`,
    );
    for (const { day } of days.rows) {
      // The first tick of every minute that carries an order book.
      const { rows } = await pool.query<{ instrument: string; depth: Book }>(
        `SELECT DISTINCT ON (instrument, date_trunc('minute', received_at))
                instrument, market_data->'depth' AS depth
         FROM market_ticks
         WHERE received_at >= $1::timestamptz AND received_at < $2::timestamptz
           AND jsonb_typeof(market_data->'depth') = 'object'
         ORDER BY instrument, date_trunc('minute', received_at), received_at`,
        [
          `${day}T${plan.slippage.from}:00+05:30`,
          `${day}T${plan.slippage.to}:00+05:30`,
        ],
      );
      process.stdout.write(`${day}: ${rows.length} stock-minutes\n`);
      for (const { instrument, depth } of rows) {
        samples.push({
          symbol: instrument.replace(/^NSE:/, ''),
          pct: roundTripPct(depth, plan.costs.tradeValue),
        });
      }
    }
  } finally {
    await pool.end();
  }
  if (samples.length === 0)
    throw new Error('No recorded ticks with bid and ask prices were found.');
  const report = formatSlippage(samples, plan.costs.slippagePct);
  process.stdout.write(`\n${report}\n`);
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(join(DATA_DIR, 'slippage-report.txt'), `${report}\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exit(1);
});
