import 'dotenv/config';
import { Pool } from 'pg';
import { formatTotals } from '../src/simulator/compare';
import {
  BASELINE,
  combineDays,
  formatDailyMatrix,
  readScorecards,
} from '../src/simulator/nightly';

// Running totals of the nightly comparisons: every config against the live
// rules over all stored days (or --from/--to). Read-only.
//
//   npm run sim:scorecard
//   npm run sim:scorecard -- --from 2026-12-21 --to 2026-12-31

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const arg = (name: string) => {
    const i = argv.indexOf(`--${name}`);
    const value = i >= 0 ? argv[i + 1] : undefined;
    if (value !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      throw new Error(
        'usage: npm run sim:scorecard -- [--from YYYY-MM-DD] [--to YYYY-MM-DD]',
      );
    }
    return value;
  };
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is not set');
  const pool = new Pool({
    connectionString,
    max: 1,
    options: '-c default_transaction_read_only=on',
  });
  try {
    const rows = await readScorecards(pool, arg('from'), arg('to'));
    if (rows.length === 0) {
      process.stdout.write(
        'No nightly comparisons stored yet. Run: npm run sim:nightly\n',
      );
      return;
    }
    const configs = [...new Set(rows.map((r) => r.config))].sort((a, b) =>
      a === BASELINE ? -1 : b === BASELINE ? 1 : a.localeCompare(b),
    );
    process.stdout.write('Per day (trades, net R):\n');
    process.stdout.write(`${formatDailyMatrix(rows)}\n\n`);
    process.stdout.write('Totals:\n');
    process.stdout.write(
      `${formatTotals(
        configs.map((c) => ({
          label: c,
          totals: combineDays(rows.filter((r) => r.config === c)),
        })),
      )}\n`,
    );
    process.stdout.write(
      '\nKeep a config only if it beats the baseline on net R over many days, including range days.\n',
    );
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    `sim:scorecard failed: ${
      error instanceof Error ? error.message : String(error)
    }\n`,
  );
  process.exit(2);
});
