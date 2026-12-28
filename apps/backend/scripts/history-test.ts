import 'dotenv/config';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { Pool } from 'pg';
import { formatIst } from '../src/clock/ist';
import { simulatorConfig } from '../src/config/simulator';
import { storedCandleDays } from '../src/simulator/candleStore';
import { formatTotals, totals } from '../src/simulator/compare';
import { compareDays, type RuleSet } from '../src/simulator/compareRunner';
import { formatMonths, ReplayLog } from '../src/simulator/replayLog';
import { buildRunRules } from '../src/simulator/ruleOverrides';
import { listRunConfigs, loadRunConfig } from '../src/simulator/runConfigs';

// Replays the days in sim_candles (npm run history:download) through the whole
// trading pipeline, with a line for every signal, check, fill and exit. The
// same lines go to a file in logs/sim. The database is opened read-only, and
// nothing is sent to Kite.
//
//   npm run history:test                                        the live rules
//   npm run history:test -- --with scoring --config bigger-moves
//   ... [--date YYYY-MM-DD | --from ... --to ...] [--symbol NSE:X] [--refused]

const USAGE =
  'usage: npm run history:test -- [--config NAME ...] [--with EXPERIMENT ...] ' +
  '[--date YYYY-MM-DD] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--symbol NSE:X ...] [--refused]';
const VALUE_ARGS = ['config', 'with', 'date', 'from', 'to', 'symbol'];

function parseArgs(argv: string[]): (name: string) => string[] {
  const args = new Map<string, string[]>();
  for (let i = 0; i < argv.length; i += 1) {
    const name = argv[i].replace(/^--/, '');
    if (argv[i] === '--refused') {
      args.set('refused', ['yes']);
      continue;
    }
    const value = argv[i + 1];
    if (
      !argv[i].startsWith('--') ||
      !VALUE_ARGS.includes(name) ||
      value === undefined ||
      value.startsWith('--') ||
      (['date', 'from', 'to'].includes(name) &&
        !/^\d{4}-\d{2}-\d{2}$/.test(value))
    ) {
      throw new Error(`${USAGE}\nConfigs: ${listRunConfigs().join(', ')}`);
    }
    args.set(name, [...(args.get(name) ?? []), value]);
    i += 1;
  }
  return (name) => args.get(name) ?? [];
}

function ruleSets(configs: string[], shared: string[]): RuleSet[] {
  const suffix = shared.length > 0 ? ` + ${shared.join(' + ')}` : '';
  if (configs.length === 0) {
    return [{ label: `live rules${suffix}`, ...buildRunRules(shared, {}) }];
  }
  return configs.map((name) => {
    const c = loadRunConfig(name);
    return {
      label: `${name}${suffix}`,
      ...buildRunRules(
        [...new Set([...shared, ...c.experiments])],
        c.overrides,
      ),
    };
  });
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const sets = ruleSets(args('config'), args('with'));
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is not configured');

  const file = resolve(
    simulatorConfig.logDir,
    `history-test_${formatIst(new Date())
      .slice(0, 19)
      .replace(/[T:]/g, '-')}.log`,
  );
  mkdirSync(dirname(file), { recursive: true });
  const print = (line: string) => {
    process.stdout.write(`${line}\n`);
    appendFileSync(file, `${line}\n`);
  };

  const pool = new Pool({
    connectionString,
    max: 2,
    // Every transaction is read-only: this tool cannot write to the DB.
    options: '-c default_transaction_read_only=on',
  });
  try {
    for (const set of sets) {
      print(
        `${set.label}: ${
          set.applied.map((a) => `${a.key} ${a.from} -> ${a.to}`).join(', ') ||
          'the rules as they are now'
        }`,
      );
    }
    process.stdout.write('Reading candles from the database...\n');
    const log = new ReplayLog(print, { refused: args('refused').length > 0 });
    const symbols = args('symbol');
    let heading = '';
    const { results, days } = await compareDays(storedCandleDays(pool), sets, {
      ...(args('from')[0] ? { from: args('from')[0] } : {}),
      ...(args('to')[0] ? { to: args('to')[0] } : {}),
      dates: args('date'),
      symbols: new Set(symbols),
      onProgress: print,
      onDay: (_date, done, total) => {
        heading = `(day ${done + 1} of ${total})`;
      },
      onStart: (label, date) =>
        log.begin(`\n=== ${date} ${heading} ${label} ===`),
      onEvent: (event) => log.observe(event),
    });
    if (days.length === 0) {
      throw new Error(
        'No stored days match. Run npm run history:download first.',
      );
    }
    for (const set of sets) {
      print(
        `\n=== ${set.label}, month by month ===\n${formatMonths(
          results.get(set.label) ?? [],
        )}`,
      );
    }
    print(
      `\n=== Totals ===\n${formatTotals(
        sets.map((s) => ({
          label: s.label,
          totals: totals(results.get(s.label) ?? []),
        })),
      )}`,
    );
    process.stdout.write(`\nSaved in ${file}\n`);
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  const { message, code } = error as { message?: string; code?: string };
  process.stderr.write(
    `history:test failed: ${message || code || String(error)}\n`,
  );
  process.exit(1);
});
