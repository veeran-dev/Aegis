import type { Pool } from 'pg';
import { instrumentConfig } from '../config/instruments';
import type { RulesConfig } from '../config/rules';
import { createAppLogger } from '../logger/appLogger';
import { dayResult, type DayResult } from './compare';
import { listSimDays, loadSimDay } from './dbDayLoader';
import { funnelBreak } from './observer';
import type { RuleOverride } from './ruleOverrides';
import { SimRunner } from './simRunner';

/** One rule set to replay: the live rules (no config) or a named config. */
export interface RuleSet {
  label: string;
  config?: RulesConfig;
  applied: RuleOverride[];
}

export interface CompareOptions {
  from?: string;
  to?: string;
  dates?: readonly string[];
  /** Only these stocks; default every stock with recorded ticks that day. */
  symbols?: ReadonlySet<string>;
  onProgress?: (line: string) => void;
}

export interface CompareResult {
  results: Map<string, DayResult[]>;
  /** Warnings and errors the runs logged (counted, not printed). */
  problems: string[];
  days: string[];
}

/** Warnings and errors of a run are collected, to keep output readable. */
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

/**
 * Replays each recorded day once per rule set through the full simulated
 * pipeline, all in memory. Only SELECTs: pass a read-only pool if you can.
 */
export async function compareRuleSets(
  pool: Pool,
  sets: readonly RuleSet[],
  options: CompareOptions = {},
): Promise<CompareResult> {
  const progress = options.onProgress ?? (() => undefined);
  const results = new Map<string, DayResult[]>(sets.map((s) => [s.label, []]));
  const problems: string[] = [];
  const days = (await listSimDays(pool))
    .filter((d) => (options.from ? d.date >= options.from : true))
    .filter((d) => (options.to ? d.date <= options.to : true))
    .filter((d) =>
      options.dates?.length ? options.dates.includes(d.date) : true,
    )
    .sort((a, b) => a.date.localeCompare(b.date));
  const ran: string[] = [];
  for (const day of days) {
    const stocks = day.instruments
      .map((i) => i.symbol)
      .filter((s) => s !== instrumentConfig.indexSymbol)
      .filter((s) => !options.symbols?.size || options.symbols.has(s));
    if (stocks.length === 0) continue;
    if (
      !day.instruments.some((i) => i.symbol === instrumentConfig.indexSymbol)
    ) {
      progress(
        `${day.date}: skipped, no ${instrumentConfig.indexSymbol} ticks (regime needs them)`,
      );
      continue;
    }
    const data = await loadSimDay(pool, day.date, stocks);
    progress(
      `${day.date}: ${stocks.length} stocks, ${data.ticks.length} ticks`,
    );
    ran.push(day.date);
    for (const set of sets) {
      const runner = new SimRunner({
        data,
        speed: 'max',
        ...(set.config ? { rulesConfig: set.config, whatIf: set.applied } : {}),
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
      progress(
        `  ${set.label.padEnd(26)} signals ${result.signals}, trades ${
          result.trades.length
        }, ` +
          `net ₹${result.trades
            .reduce((sum, t) => sum + t.netPnl, 0)
            .toFixed(2)}`,
      );
    }
  }
  return { results, problems, days: ran };
}
