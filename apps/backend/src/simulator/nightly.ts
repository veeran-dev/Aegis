import type { Pool } from 'pg';
import { totals, type RunTotals, type TradeResult } from './compare';
import { compareRuleSets, type RuleSet } from './compareRunner';
import type { RuleOverride } from './ruleOverrides';
import type { RunConfig } from './runConfigs';

export const BASELINE = 'baseline';

export interface ScorecardRow {
  date: string;
  config: string;
  rules: RuleOverride[];
  totals: RunTotals;
  trades: TradeResult[];
}

/**
 * Replays one recorded day for the live rules and every config, and stores a
 * row per config in config_scorecards (replacing an earlier run of that day).
 * `readPool` only SELECTs; `writePool` writes only config_scorecards.
 */
export async function runNightlyComparison(input: {
  readPool: Pool;
  writePool: Pool;
  date: string;
  configs: readonly RunConfig[];
  onProgress?: (line: string) => void;
}): Promise<ScorecardRow[]> {
  const sets: RuleSet[] = [
    { label: BASELINE, applied: [] },
    ...input.configs.map((c) => ({
      label: c.name,
      config: c.config,
      applied: c.applied,
    })),
  ];
  const outcome = await compareRuleSets(input.readPool, sets, {
    dates: [input.date],
    ...(input.onProgress ? { onProgress: input.onProgress } : {}),
  });
  if (!outcome.days.includes(input.date)) return [];
  const rows = sets.map((set): ScorecardRow => {
    const days = outcome.results.get(set.label) ?? [];
    return {
      date: input.date,
      config: set.label,
      rules: set.applied,
      totals: totals(days),
      trades: days.flatMap((d) => d.trades),
    };
  });
  for (const row of rows) {
    await input.writePool.query(
      `INSERT INTO config_scorecards (trade_date, config, rules, totals, trades)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (trade_date, config) DO UPDATE
         SET rules = EXCLUDED.rules, totals = EXCLUDED.totals,
             trades = EXCLUDED.trades, created_at = now()`,
      [
        row.date,
        row.config,
        JSON.stringify(row.rules),
        JSON.stringify(row.totals),
        JSON.stringify(row.trades),
      ],
    );
  }
  return rows;
}

/** Several days of one config as one total; drawdown over the daily net P&L in date order. */
export function combineDays(
  days: ReadonlyArray<{ date: string; totals: RunTotals }>,
): RunTotals {
  const sorted = [...days].sort((a, b) => a.date.localeCompare(b.date));
  let equity = 0;
  let peak = 0;
  let maxDrawdown = 0;
  for (const d of sorted) {
    equity += d.totals.netPnl;
    peak = Math.max(peak, equity);
    maxDrawdown = Math.min(maxDrawdown, equity - peak);
  }
  const sum = (key: keyof RunTotals) =>
    sorted.reduce((a, d) => a + d.totals[key], 0);
  const round2 = (x: number) => Math.round(x * 100) / 100;
  return {
    days: sorted.length,
    signals: sum('signals'),
    approved: sum('approved'),
    trades: sum('trades'),
    wins: sum('wins'),
    grossPnl: round2(sum('grossPnl')),
    charges: round2(sum('charges')),
    netPnl: round2(sum('netPnl')),
    totalR: round2(sum('totalR')),
    maxDrawdown: round2(maxDrawdown),
  };
}

/** Rows from config_scorecards, oldest first. */
export async function readScorecards(
  pool: Pool,
  from?: string,
  to?: string,
): Promise<Array<{ date: string; config: string; totals: RunTotals }>> {
  const result = await pool.query<{
    trade_date: string;
    config: string;
    totals: RunTotals;
  }>(
    `SELECT trade_date::text AS trade_date, config, totals FROM config_scorecards
     WHERE ($1::date IS NULL OR trade_date >= $1) AND ($2::date IS NULL OR trade_date <= $2)
     ORDER BY trade_date, config`,
    [from ?? null, to ?? null],
  );
  return result.rows.map((r) => ({
    date: r.trade_date,
    config: r.config,
    totals: r.totals,
  }));
}

/** Net R per day and config, for a compact matrix. */
export function formatDailyMatrix(
  rows: ReadonlyArray<{ date: string; config: string; totals: RunTotals }>,
): string {
  const configs = [...new Set(rows.map((r) => r.config))].sort((a, b) =>
    a === BASELINE ? -1 : b === BASELINE ? 1 : a.localeCompare(b),
  );
  const dates = [...new Set(rows.map((r) => r.date))].sort();
  const width = Math.max(10, ...configs.map((c) => c.length + 2));
  const cell = (date: string, config: string) => {
    const t = rows.find((r) => r.date === date && r.config === config)?.totals;
    return (
      t
        ? `${t.trades}t ${t.totalR >= 0 ? '+' : ''}${t.totalR.toFixed(1)}R`
        : '-'
    ).padStart(width);
  };
  return [
    `${'date'.padEnd(12)}${configs.map((c) => c.padStart(width)).join('')}`,
    ...dates.map(
      (d) => `${d.padEnd(12)}${configs.map((c) => cell(d, c)).join('')}`,
    ),
  ].join('\n');
}
