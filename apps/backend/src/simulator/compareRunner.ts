import type { Pool } from 'pg';
import type { AnyEnvelope } from '../bus/envelope';
import { instrumentConfig } from '../config/instruments';
import type { RulesConfig } from '../config/rules';
import { createAppLogger } from '../logger/appLogger';
import {
  dayResult,
  explainSkips,
  formatFiltered,
  type DayResult,
} from './compare';
import { recordedDays, type DaySource } from './daySource';
import { funnelBreak, type SimReport } from './observer';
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
  /** The full report of each finished run, for a deeper analysis. */
  onReport?: (label: string, date: string, report: SimReport) => void;
  /** Called before each day with how many are done and how many there are. */
  onDay?: (date: string, done: number, total: number) => void;
  /** Called when a rule set starts on a day. */
  onStart?: (label: string, date: string) => void;
  /** Every event of the running simulation, as it happens. */
  onEvent?: (event: AnyEnvelope) => void;
  /** Hands over the running simulation, so it can be stopped. */
  onRunner?: (runner: SimRunner) => void;
  /** Checked between runs; true ends the comparison early. */
  stopped?: () => boolean;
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
export const compareRuleSets = (
  pool: Pool,
  sets: readonly RuleSet[],
  options: CompareOptions = {},
): Promise<CompareResult> => compareDays(recordedDays(pool), sets, options);

/** Same, for any source of days. A day counts only when every set finished. */
export async function compareDays(
  source: DaySource,
  sets: readonly RuleSet[],
  options: CompareOptions = {},
): Promise<CompareResult> {
  const progress = options.onProgress ?? (() => undefined);
  const results = new Map<string, DayResult[]>(sets.map((s) => [s.label, []]));
  const problems: string[] = [];
  const days = (await source.list())
    .filter((d) => (options.from ? d.date >= options.from : true))
    .filter((d) => (options.to ? d.date <= options.to : true))
    .filter((d) =>
      options.dates?.length ? options.dates.includes(d.date) : true,
    )
    .sort((a, b) => a.date.localeCompare(b.date));
  const ran: string[] = [];
  for (const [index, day] of days.entries()) {
    if (options.stopped?.()) break;
    options.onDay?.(day.date, index, days.length);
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
    const data = await source.load(day.date, stocks);
    progress(
      `${day.date}: ${stocks.length} stocks, ${data.ticks.length} ticks`,
    );
    const finished: Array<() => void> = [];
    let baselineSkips: string | undefined;
    for (const set of sets) {
      options.onStart?.(set.label, day.date);
      const runner = new SimRunner({
        data,
        ...(options.onEvent ? { onEvent: options.onEvent } : {}),
        speed: 'max',
        ...(source.config ? { config: source.config } : {}),
        ...(set.config ? { rulesConfig: set.config, whatIf: set.applied } : {}),
        createLogger: () => quietLogger(problems),
        wait: async () => undefined,
        yieldToHost: () => new Promise((done) => setImmediate(done)),
      });
      options.onRunner?.(runner);
      const report = await runner.run();
      if (options.stopped?.()) break;
      const { status, error } = runner.state();
      if (status === 'error' && options.onReport) {
        throw new Error(`${day.date}: ${error ?? 'the simulation failed'}`);
      }
      const result = dayResult(
        day.date,
        stocks.length,
        report,
        funnelBreak(report.funnel),
      );
      // The same for every rule set: the filters are not part of the rules.
      const filtered = finished.length === 0 ? formatFiltered(result) : '';
      if (filtered) progress(filtered);
      finished.push(() => {
        results.get(set.label)?.push(result);
        options.onReport?.(set.label, day.date, report);
      });
      progress(
        `  ${set.label.padEnd(26)} signals ${result.signals}, trades ${
          result.trades.length
        }, ` +
          `net ₹${result.trades
            .reduce((sum, t) => sum + t.netPnl, 0)
            .toFixed(2)}`,
      );
      const skips = explainSkips(result.skipReasons);
      if (skips && skips !== baselineSkips) {
        progress(`      checks without a signal: ${skips}`);
      }
      baselineSkips ??= skips;
    }
    if (finished.length < sets.length) break;
    ran.push(day.date);
    for (const keep of finished) keep();
  }
  return { results, problems, days: ran };
}
