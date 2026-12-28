import { swingConfig, type SwingConfig } from '../config/swing';
import { priceChange } from './corporateActions';
import type { SwingAction, SwingBar, SymbolRename } from './types';

/** Prices of one share on the shared list of sessions; NaN = did not trade. */
export interface PriceSeries {
  symbol: string;
  /** Adjusted closes, gaps filled for a few sessions. */
  close: Float64Array;
  turnover: Float64Array;
  sessionsTraded: number;
  /** Real (unadjusted) close of the last session; NaN if it did not trade. */
  lastClose: number;
}

export interface DayBars {
  date: string;
  bars: readonly SwingBar[];
}

/** The symbol a share has on `asOf`, given its symbol on `date`. */
export function currentSymbol(
  symbol: string,
  date: string,
  asOf: string,
  renames: readonly SymbolRename[],
): string {
  let now = symbol;
  for (const r of renames) {
    if (r.from === now && r.date > date && r.date <= asOf) now = r.to;
  }
  return now;
}

export function groupActions(
  actions: readonly SwingAction[],
  asOf: string,
  renames: readonly SymbolRename[],
): Map<string, SwingAction[]> {
  const grouped = new Map<string, SwingAction[]>();
  for (const a of actions) {
    if (a.exDate > asOf) continue;
    const symbol = currentSymbol(a.symbol, a.exDate, asOf, renames);
    const list = grouped.get(symbol) ?? [];
    list.push(a);
    grouped.set(symbol, list);
  }
  return grouped;
}

/** Joins renamed symbols and adjusts for splits, bonuses and demergers. */
export function buildSeries(
  days: readonly DayBars[],
  actions: readonly SwingAction[],
  renames: readonly SymbolRename[],
  cfg: SwingConfig = swingConfig,
): Map<string, PriceSeries> {
  const n = days.length;
  const asOf = days[n - 1]?.date ?? '';
  const recent = renames.filter((r) => r.date > (days[0]?.date ?? ''));
  const renamed = new Set(recent.map((r) => r.from));
  const raw = new Map<string, (SwingBar | undefined)[]>();
  days.forEach(({ date, bars }, i) => {
    for (const bar of bars) {
      const symbol = renamed.has(bar.symbol)
        ? currentSymbol(bar.symbol, date, asOf, recent)
        : bar.symbol;
      let row = raw.get(symbol);
      if (!row) raw.set(symbol, (row = new Array(n).fill(undefined)));
      row[i] = row[i] ?? bar;
    }
  });
  const byShare = groupActions(actions, asOf, recent);
  const series = new Map<string, PriceSeries>();
  for (const [symbol, row] of raw) {
    series.set(symbol, toSeries(symbol, row, days, byShare.get(symbol), cfg));
  }
  return series;
}

function toSeries(
  symbol: string,
  row: readonly (SwingBar | undefined)[],
  days: readonly DayBars[],
  actions: readonly SwingAction[] | undefined,
  cfg: SwingConfig,
): PriceSeries {
  const n = row.length;
  const close = new Float64Array(n).fill(NaN);
  const turnover = new Float64Array(n);
  let sessionsTraded = 0;
  let factor = 1;
  // Newest first, so each change applies to everything before its ex-date.
  for (let i = n - 1; i >= 0; i -= 1) {
    const bar = row[i];
    if (!bar) continue;
    sessionsTraded += 1;
    close[i] = bar.close * factor;
    turnover[i] = bar.turnover;
    if (!actions) continue;
    let before = i - 1;
    while (before >= 0 && !row[before]) before -= 1;
    const previous = before >= 0 ? row[before] : undefined;
    if (!previous) continue;
    const due = actions.filter(
      (a) => a.exDate > days[before].date && a.exDate <= days[i].date,
    );
    factor *= priceChange(
      due,
      previous.close,
      bar.open,
      cfg.corporateActions,
    ).factor;
  }
  let gap = 0;
  for (let i = 1; i < n; i += 1) {
    if (row[i]) gap = 0;
    else if ((gap += 1) <= cfg.maxFillSessions) close[i] = close[i - 1];
  }
  return {
    symbol,
    close,
    turnover,
    sessionsTraded,
    lastClose: row[n - 1]?.close ?? NaN,
  };
}
