import 'dotenv/config';
import { Pool } from 'pg';
import { formatTotals } from '../src/simulator/compare';
import { listSimDays } from '../src/simulator/dbDayLoader';
import { runNightlyComparison } from '../src/simulator/nightly';
import { loadAllRunConfigs } from '../src/simulator/runConfigs';

// Replays one recorded day for the live rules and every configs/*.json, and
// stores the results in config_scorecards. The app does this by itself after
// each close; run it by hand for an earlier day or after editing configs.
//
//   npm run sim:nightly                     latest recorded day
//   npm run sim:nightly -- --date 2026-12-23

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const dateIndex = argv.indexOf('--date');
  let date = dateIndex >= 0 ? argv[dateIndex + 1] : undefined;
  if (date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error('usage: npm run sim:nightly -- [--date YYYY-MM-DD]');
  }
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is not set');
  const configs = loadAllRunConfigs();
  if (configs.length === 0)
    throw new Error('No configs in apps/backend/configs');
  const readPool = new Pool({
    connectionString,
    max: 2,
    options: '-c default_transaction_read_only=on',
  });
  const writePool = new Pool({ connectionString, max: 1 });
  try {
    date ??= (await listSimDays(readPool))
      .map((d) => d.date)
      .sort()
      .pop();
    if (!date) throw new Error('No recorded days');
    process.stdout.write(
      `${date}: baseline + ${configs.map((c) => c.name).join(', ')}\n`,
    );
    const rows = await runNightlyComparison({
      readPool,
      writePool,
      date,
      configs,
      onProgress: (line) => process.stdout.write(`${line}\n`),
    });
    if (rows.length === 0)
      throw new Error(`${date} could not be replayed (no index ticks?)`);
    process.stdout.write(
      `\n${formatTotals(
        rows.map((r) => ({ label: r.config, totals: r.totals })),
      )}\n`,
    );
    process.stdout.write('\nSaved. Running totals: npm run sim:scorecard\n');
  } finally {
    await readPool.end();
    await writePool.end();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    `sim:nightly failed: ${
      error instanceof Error ? error.message : String(error)
    }\n`,
  );
  process.exit(2);
});
