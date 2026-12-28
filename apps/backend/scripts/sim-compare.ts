import 'dotenv/config';
import { writeFileSync } from 'node:fs';
import { Pool } from 'pg';
import {
  formatRejected,
  formatTotals,
  totals,
  type DayResult,
} from '../src/simulator/compare';
import { compareRuleSets, type RuleSet } from '../src/simulator/compareRunner';
import {
  buildRunRules,
  RULE_EXPERIMENTS,
} from '../src/simulator/ruleOverrides';
import {
  listRunConfigs,
  loadAllRunConfigs,
  loadRunConfig,
} from '../src/simulator/runConfigs';

// Compares the live rules (baseline) with rule configurations over recorded
// days. Each day runs once per rule set through the full simulated pipeline,
// all in memory; the database is opened read-only and nothing is written.
//
//   npm run sim:compare -- --all-configs                         every configs/*.json
//   npm run sim:compare -- --config orb-lite --config sideways-breakouts
//   npm run sim:compare -- --experiment orbTrendGate [--set orb.minVolRatio=1.2]
//   npm run sim:compare -- --with scoring --config room-check      scoring on in every run
//   ... [--date YYYY-MM-DD | --from YYYY-MM-DD --to YYYY-MM-DD] [--symbol NSE:X] [--out file.json]

const USAGE =
  'usage: npm run sim:compare -- (--all-configs | --config NAME ... | --experiment NAME ...) ' +
  '[--with NAME ...] [--set key=number] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--date YYYY-MM-DD] ' +
  '[--symbol NSE:X] [--out file.json]';

function parseArgs(argv: string[]): Map<string, string[]> {
  const args = new Map<string, string[]>();
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith('--'))
      throw new Error(`${USAGE}\nUnexpected argument: ${key}`);
    if (key === '--all-configs') {
      args.set('all-configs', ['yes']);
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`${USAGE}\nMissing value for ${key}`);
    }
    args.set(key.slice(2), [...(args.get(key.slice(2)) ?? []), value]);
    i += 1;
  }
  return args;
}

const isDate = (value: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(value);

function ruleSets(args: Map<string, string[]>): RuleSet[] {
  // Experiments switched on in every run, the baseline included.
  const shared = args.get('with') ?? [];
  const rulesWith = (
    names: readonly string[],
    overrides: Readonly<Record<string, number>>,
  ) => buildRunRules([...new Set([...shared, ...names])], overrides);
  const sets: RuleSet[] =
    shared.length > 0
      ? [{ label: `baseline + ${shared.join('+')}`, ...rulesWith([], {}) }]
      : [{ label: 'baseline (live rules)', applied: [] }];
  const configs = args.has('all-configs')
    ? loadAllRunConfigs()
    : (args.get('config') ?? []).map((name) => loadRunConfig(name));
  for (const c of configs)
    sets.push({ label: c.name, ...rulesWith(c.experiments, c.overrides) });

  const experiments = args.get('experiment') ?? [];
  const overrides: Record<string, number> = {};
  for (const pair of args.get('set') ?? []) {
    const [key, value] = pair.split('=');
    overrides[key] = Number(value);
  }
  const add = (label: string, names: string[]) => {
    const { config, applied } = rulesWith(names, overrides);
    const changes = applied.map((a) => `${a.key}=${a.to}`).join(',');
    sets.push({ label: label || changes, config, applied });
  };
  for (const name of experiments) add(name, [name]);
  if (experiments.length > 1) add(experiments.join('+'), experiments);
  if (experiments.length === 0 && Object.keys(overrides).length > 0)
    add('', []);

  if (sets.length === 1) {
    throw new Error(
      `${USAGE}\nConfigs: ${listRunConfigs().join(', ') || 'none'}\n` +
        `Experiments: ${Object.keys(RULE_EXPERIMENTS).join(', ')}`,
    );
  }
  return sets;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const sets = ruleSets(args);
  const from = args.get('from')?.[0];
  const to = args.get('to')?.[0];
  const dates = args.get('date') ?? [];
  for (const value of [from, to, ...dates]) {
    if (value !== undefined && !isDate(value))
      throw new Error(`${USAGE}\nInvalid date ${value}`);
  }

  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is not set');
  const pool = new Pool({
    connectionString,
    max: 2,
    // Every transaction is read-only: this tool cannot write to the DB.
    options: '-c default_transaction_read_only=on',
  });

  let results = new Map<string, DayResult[]>();
  let problems: string[] = [];
  try {
    for (const set of args.has('with') ? sets : sets.slice(1)) {
      process.stdout.write(
        `${set.label}: ${
          set.applied.map((a) => `${a.key} ${a.from} -> ${a.to}`).join(', ') ||
          'no changes'
        }\n`,
      );
    }
    const outcome = await compareRuleSets(pool, sets, {
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      dates,
      symbols: new Set(args.get('symbol') ?? []),
      onProgress: (line) => process.stdout.write(`${line}\n`),
    });
    if (outcome.days.length === 0) throw new Error('No recorded days match.');
    results = outcome.results;
    problems = outcome.problems;
  } finally {
    await pool.end();
  }

  const rows = sets.map((s) => ({
    label: s.label,
    totals: totals(results.get(s.label) ?? []),
  }));
  process.stdout.write(`\n=== Totals ===\n${formatTotals(rows)}\n`);
  if (rows[0].totals.signals === 0) {
    process.stdout.write(
      `\nThe ${rows[0].label} run gave no signals on these days, so rules that only ` +
        'refuse signals (day-rank, room-check, min-profit) have nothing to act on here.' +
        `${
          args.has('with')
            ? ''
            : ' To test them on more signals, add: --with scoring'
        }\n`,
    );
  }
  for (const set of sets) {
    const trades = (results.get(set.label) ?? []).flatMap((d) => d.trades);
    if (trades.length === 0) continue;
    process.stdout.write(`\n${set.label} trades:\n`);
    for (const t of trades) {
      process.stdout.write(
        `  ${t.date} ${t.symbol.padEnd(16)} ${t.side.padEnd(
          4,
        )} ${t.setup.padEnd(15)} ` +
          `qty ${t.quantity} entry ${t.entry} exit ${t.exit ?? '-'} (${
            t.exitReason ?? '-'
          }) ` +
          `net ₹${t.netPnl.toFixed(2)} ${t.r.toFixed(2)}R\n`,
      );
    }
  }
  for (const set of sets) {
    const rejected = (results.get(set.label) ?? []).flatMap((d) =>
      d.rejected.map((r) => formatRejected(d.date, r)),
    );
    if (rejected.length === 0) continue;
    process.stdout.write(
      `\n${set.label} signals the risk manager rejected:\n${rejected.join(
        '\n',
      )}\n`,
    );
  }
  if (problems.length > 0) {
    const counts = new Map<string, number>();
    for (const p of problems) counts.set(p, (counts.get(p) ?? 0) + 1);
    process.stdout.write(`\nWarnings during the runs (${problems.length}):\n`);
    for (const [msg, n] of [...counts]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)) {
      process.stdout.write(`  ${n} x ${msg}\n`);
    }
  }
  process.stdout.write(
    '\nJudge by net R over many days, including range days. One day decides nothing.\n',
  );

  const out = args.get('out')?.[0];
  if (out) {
    writeFileSync(
      out,
      JSON.stringify(
        sets.map((s) => ({
          label: s.label,
          rules: s.applied,
          totals: rows.find((r) => r.label === s.label)?.totals,
          days: results.get(s.label),
        })),
        null,
        2,
      ),
    );
    process.stdout.write(`Wrote ${out}\n`);
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    `sim:compare failed: ${
      error instanceof Error ? error.message : String(error)
    }\n`,
  );
  process.exit(2);
});
