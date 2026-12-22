import 'dotenv/config';
import { writeFileSync } from 'node:fs';
import { Pool } from 'pg';
import { instrumentConfig } from '../src/config/instruments';
import type { RulesConfig } from '../src/config/rules';
import { createAppLogger } from '../src/logger/appLogger';
import {
  dayResult,
  formatTotals,
  totals,
  type DayResult,
} from '../src/simulator/compare';
import { listSimDays, loadSimDay } from '../src/simulator/dbDayLoader';
import { funnelBreak } from '../src/simulator/observer';
import {
  buildRunRules,
  RULE_EXPERIMENTS,
  type RuleOverride,
} from '../src/simulator/ruleOverrides';
import { SimRunner } from '../src/simulator/simRunner';

// Compares the live rules (baseline) with rule experiments over recorded days.
// Each day runs once per rule set through the full simulated pipeline, all in
// memory; the database is opened read-only and nothing is written.
//
//   npm run sim:compare -- --experiment orbTrendGate
//   npm run sim:compare -- --experiment orbTrendGate --from 2026-12-17 --to 2026-12-22
//   npm run sim:compare -- --experiment orbTrendGate --symbol NSE:HAL --symbol NSE:TMCV
//   ... [--date 2026-12-22] [--set orb.minVolRatio=1.2] [--out compare.json]

const USAGE =
  'usage: npm run sim:compare -- --experiment NAME [--experiment NAME] ' +
  '[--from YYYY-MM-DD] [--to YYYY-MM-DD] [--date YYYY-MM-DD] [--symbol NSE:X] ' +
  '[--set key=number] [--out file.json]';

interface RuleSet {
  label: string;
  config?: RulesConfig;
  applied: RuleOverride[];
}

function parseArgs(argv: string[]): Map<string, string[]> {
  const args = new Map<string, string[]>();
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const value = argv[i + 1];
    if (
      !key.startsWith('--') ||
      value === undefined ||
      value.startsWith('--')
    ) {
      throw new Error(`${USAGE}\nUnexpected argument: ${key}`);
    }
    args.set(key.slice(2), [...(args.get(key.slice(2)) ?? []), value]);
    i += 1;
  }
  return args;
}

const isDate = (value: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(value);

function ruleSets(args: Map<string, string[]>): RuleSet[] {
  const experiments = args.get('experiment') ?? [];
  if (experiments.length === 0) {
    throw new Error(
      `${USAGE}\nKnown experiments: ${Object.keys(RULE_EXPERIMENTS).join(
        ', ',
      )}`,
    );
  }
  const overrides: Record<string, number> = {};
  for (const pair of args.get('set') ?? []) {
    const [key, value] = pair.split('=');
    overrides[key] = Number(value);
  }
  const sets: RuleSet[] = [{ label: 'baseline (live rules)', applied: [] }];
  const add = (label: string, names: string[]) => {
    const { config, applied } = buildRunRules(names, overrides);
    sets.push({ label, config, applied });
  };
  for (const name of experiments) add(name, [name]);
  if (experiments.length > 1) add(experiments.join('+'), experiments);
  return sets;
}

/** Warnings and errors of a run are counted, not printed, to keep output readable. */
function quietLogger(problems: string[]) {
  return createAppLogger({
    level: 'warn',
    mode: 'replay',
    destination: {
      write: (chunk: string) => {
        for (const line of chunk.split('\n')) {
          if (!line.trim()) continue;
          try {
            const { msg } = JSON.parse(line) as { msg?: string };
            problems.push(String(msg ?? line));
          } catch {
            problems.push(line);
          }
        }
      },
    },
  });
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const sets = ruleSets(args);
  const from = args.get('from')?.[0];
  const to = args.get('to')?.[0];
  const only = args.get('date') ?? [];
  for (const value of [from, to, ...only]) {
    if (value !== undefined && !isDate(value)) {
      throw new Error(`${USAGE}\nInvalid date ${value}`);
    }
  }
  const wanted = new Set(args.get('symbol') ?? []);

  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is not set');
  const pool = new Pool({
    connectionString,
    max: 2,
    // Every transaction is read-only: this tool cannot write to the DB.
    options: '-c default_transaction_read_only=on',
  });

  const results = new Map<string, DayResult[]>(sets.map((s) => [s.label, []]));
  const problems: string[] = [];
  try {
    const days = (await listSimDays(pool))
      .filter((d) => (from ? d.date >= from : true))
      .filter((d) => (to ? d.date <= to : true))
      .filter((d) => (only.length > 0 ? only.includes(d.date) : true))
      .sort((a, b) => a.date.localeCompare(b.date));
    if (days.length === 0) throw new Error('No recorded days match.');

    for (const day of days) {
      const stocks = day.instruments
        .map((i) => i.symbol)
        .filter((s) => s !== instrumentConfig.indexSymbol)
        .filter((s) => wanted.size === 0 || wanted.has(s));
      if (stocks.length === 0) continue;
      if (
        !day.instruments.some((i) => i.symbol === instrumentConfig.indexSymbol)
      ) {
        process.stdout.write(
          `${day.date}: skipped, no ${instrumentConfig.indexSymbol} ticks (regime needs them)\n`,
        );
        continue;
      }
      const data = await loadSimDay(pool, day.date, stocks);
      process.stdout.write(
        `${day.date}: ${stocks.length} stocks, ${data.ticks.length} ticks\n`,
      );
      for (const set of sets) {
        const runner = new SimRunner({
          data,
          speed: 'max',
          ...(set.config
            ? { rulesConfig: set.config, whatIf: set.applied }
            : {}),
          createLogger: () => quietLogger(problems),
          wait: async () => undefined,
          yieldToHost: () => new Promise((done) => setImmediate(done)),
        });
        const report = await runner.run();
        const result = dayResult(
          day.date,
          stocks.length,
          report,
          funnelBreak(report.funnel),
        );
        results.get(set.label)?.push(result);
        process.stdout.write(
          `  ${set.label.padEnd(26)} signals ${result.signals}, trades ${
            result.trades.length
          }, ` +
            `net ₹${result.trades
              .reduce((sum, t) => sum + t.netPnl, 0)
              .toFixed(2)}\n`,
        );
      }
    }
  } finally {
    await pool.end();
  }

  const rows = sets.map((s) => ({
    label: s.label,
    totals: totals(results.get(s.label) ?? []),
  }));
  process.stdout.write(`\n=== Totals ===\n${formatTotals(rows)}\n`);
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
