import { parseHhmm } from '../clock/ist';
import type { RiskConfig } from '../config/risk';
import { computeCharges, ratesFor } from '../shared/charges';
import { directionOf } from '../shared/direction';
import type { Side } from '../types/core';
import { inPlayPlan, type InPlayPlan } from './plan';

/** [start "HH:MM", open, high, low, close, volume] of a 15-minute candle. */
export type Bar = readonly [string, number, number, number, number, number];
/** IST date -> that day's candles, oldest first. */
export type Days = Readonly<Record<string, readonly Bar[]>>;

export interface Trade {
  symbol: string;
  date: string;
  /** Start of the candle the trade entered on. */
  time: string;
  side: Side;
  inPlay: boolean;
  openingVolumeRatio: number;
  strengthPct: number;
  entry: number;
  stop: number;
  exit: number;
  exitTime: string;
  /** Result before any cost, percent of the entry price. */
  grossPct: number;
}

/** Absorbs floating-point noise on a move of exactly the limit. */
const EPSILON = 1e-9;

const mean = (values: readonly number[]): number =>
  values.reduce((sum, v) => sum + v, 0) / values.length;

/** Every first break of the 30-minute range on eligible days, filter or not. */
export function findTrades(
  symbol: string,
  days: Days,
  index: Days,
  plan: InPlayPlan = inPlayPlan,
): Trade[] {
  const { eligible, signal } = plan;
  const dates = Object.keys(days).sort();
  const indexDates = Object.keys(index).sort();
  const indexBefore = new Map(
    indexDates.map((date, i) => [date, indexDates[i - 1]]),
  );
  const trades: Trade[] = [];
  for (let k = eligible.minHistoryDays; k < dates.length; k += 1) {
    const date = dates[k];
    const bars = days[date];
    const previous = days[dates[k - 1]];
    const previousClose = previous[previous.length - 1][4];
    const indexBars = index[date];
    const indexPrevious = index[indexBefore.get(date) ?? ''];
    if (bars.length < eligible.minCandles || !indexBars || !indexPrevious)
      continue;
    if (previousClose < eligible.minPreviousClose) continue;
    const gapPct = (bars[0][1] / previousClose - 1) * 100;
    if (Math.abs(gapPct) >= eligible.maxGapPct) continue;
    const turnover = mean(
      dates
        .slice(k - eligible.turnoverDays, k)
        .map((d) => days[d].reduce((sum, b) => sum + b[4] * b[5], 0)),
    );
    if (turnover < eligible.minAvgTurnover) continue;
    const usualVolume = mean(
      dates.slice(k - signal.volumeDays, k).map((d) => days[d][0][5]),
    );
    if (!(usualVolume > 0)) continue;

    const found = firstBreak(bars, plan);
    if (!found) continue;
    const { at, side, stop } = found;
    const indexBar = indexBars.find((b) => b[0] === bars[at][0]);
    if (!indexBar) continue;
    const dir = directionOf(side);
    const indexClose = indexPrevious[indexPrevious.length - 1][4];
    const strengthPct =
      dir.sign * (bars[at][4] / previousClose - indexBar[4] / indexClose) * 100;
    const result = holdToClose(bars, at + 1, side, stop, plan.exitAt);
    if (!result) continue;
    const openingVolumeRatio = bars[0][5] / usualVolume;
    trades.push({
      symbol,
      date,
      time: bars[at + 1][0],
      side,
      openingVolumeRatio,
      strengthPct,
      inPlay:
        openingVolumeRatio >= signal.minOpeningVolumeRatio &&
        strengthPct > signal.minStrengthPct + EPSILON,
      stop,
      ...result,
    });
  }
  return trades;
}

function firstBreak(
  bars: readonly Bar[],
  plan: InPlayPlan,
): { at: number; side: Side; stop: number } | undefined {
  const { rangeCandles, lastCandleStart } = plan.signal;
  const range = bars.slice(0, rangeCandles);
  const high = Math.max(...range.map((b) => b[2]));
  const low = Math.min(...range.map((b) => b[3]));
  for (let i = rangeCandles; i < bars.length - 1; i += 1) {
    if (parseHhmm(bars[i][0]) > parseHhmm(lastCandleStart)) return undefined;
    if (bars[i][4] > high) return { at: i, side: 'BUY', stop: low };
    if (bars[i][4] < low) return { at: i, side: 'SELL', stop: high };
  }
  return undefined;
}

function holdToClose(
  bars: readonly Bar[],
  from: number,
  side: Side,
  stop: number,
  exitAt: string,
):
  | { entry: number; exit: number; exitTime: string; grossPct: number }
  | undefined {
  const dir = directionOf(side);
  const entry = bars[from][1];
  // The next candle opened beyond the stop already: no trade.
  if (!dir.beyond(entry, stop)) return undefined;
  const done = (exit: number, exitTime: string) => ({
    entry,
    exit,
    exitTime,
    grossPct: (dir.distance(exit, entry) / entry) * 100,
  });
  let last = bars[from];
  for (const bar of bars.slice(from)) {
    if (parseHhmm(bar[0]) >= parseHhmm(exitAt)) break;
    const worst = side === 'BUY' ? bar[3] : bar[2];
    if (!dir.beyond(worst, stop)) {
      return done(dir.beyond(bar[1], stop) ? stop : bar[1], bar[0]);
    }
    last = bar;
  }
  return done(last[4], exitAt);
}

/** Charges of the trade as a percentage of its value. */
export function chargesPct(trade: Trade, tradeValue: number): number {
  const exitValue = (tradeValue * trade.exit) / trade.entry;
  const [buy, sell] =
    trade.side === 'BUY' ? [tradeValue, exitValue] : [exitValue, tradeValue];
  return (
    (computeCharges(buy, sell, ratesFor(trade.date)).total / tradeValue) * 100
  );
}

export interface Summary {
  trades: number;
  /** Average percent per trade. */
  average: number;
  /** t-value with whole days as the independent unit. */
  t: number;
  winPct: number;
}

export function summarise(
  rows: ReadonlyArray<{ date: string; pct: number }>,
): Summary {
  if (rows.length === 0) return { trades: 0, average: 0, t: 0, winPct: 0 };
  const average = mean(rows.map((r) => r.pct));
  const perDay = new Map<string, number>();
  for (const { date, pct } of rows) {
    perDay.set(date, (perDay.get(date) ?? 0) + pct - average);
  }
  const error =
    Math.sqrt([...perDay.values()].reduce((sum, v) => sum + v * v, 0)) /
    rows.length;
  return {
    trades: rows.length,
    average,
    t: error > 0 ? average / error : 0,
    winPct: (100 * rows.filter((r) => r.pct > 0).length) / rows.length,
  };
}

export interface NetRow {
  date: string;
  pct: number;
}

export function netRows(
  trades: readonly Trade[],
  slippagePct: number,
  plan: InPlayPlan = inPlayPlan,
): NetRow[] {
  return trades.map((t) => ({
    date: t.date,
    pct: t.grossPct - chargesPct(t, plan.costs.tradeValue) - slippagePct,
  }));
}

export interface Check {
  name: string;
  passed: boolean;
  detail: string;
}

const pct = (value: number): string =>
  `${value >= 0 ? '+' : ''}${value.toFixed(3)}%`;

/** The pass mark written down in the plan. */
export function verdict(
  trades: readonly Trade[],
  plan: InPlayPlan = inPlayPlan,
): { passed: boolean; checks: Check[] } {
  const rows = netRows(
    trades.filter((t) => t.inPlay),
    plan.costs.slippagePct,
    plan,
  );
  const all = summarise(rows);
  const first = summarise(rows.filter((r) => r.date < plan.secondHalfFrom));
  const second = summarise(rows.filter((r) => r.date >= plan.secondHalfFrom));
  const days = new Map<string, number>();
  for (const r of rows) days.set(r.date, (days.get(r.date) ?? 0) + r.pct);
  const best = new Set(
    [...days]
      .sort((a, b) => b[1] - a[1])
      .slice(0, plan.pass.bestDaysRemoved)
      .map(([date]) => date),
  );
  const trimmed = summarise(rows.filter((r) => !best.has(r.date)));
  const checks: Check[] = [
    {
      name: `At least ${plan.pass.minTrades} trades`,
      passed: all.trades >= plan.pass.minTrades,
      detail: String(all.trades),
    },
    {
      name: `Average above zero after costs, t at least ${plan.pass.minT}`,
      passed: all.average > 0 && all.t >= plan.pass.minT,
      detail: `${pct(all.average)}, t ${all.t.toFixed(1)}`,
    },
    {
      name: 'Above zero in both halves',
      passed: first.average > 0 && second.average > 0,
      detail: `${pct(first.average)} (${first.trades}), ${pct(
        second.average,
      )} (${second.trades})`,
    },
    {
      name: `Above zero without the ${plan.pass.bestDaysRemoved} best days`,
      passed: trimmed.average > 0,
      detail: pct(trimmed.average),
    },
  ];
  return { passed: checks.every((c) => c.passed), checks };
}

/** In-play trades that fit the risk limits, highest opening volume first. */
export function withinRiskLimits(
  trades: readonly Trade[],
  risk: Pick<
    RiskConfig,
    | 'maxOpenPositions'
    | 'maxTradesPerDay'
    | 'maxStopDistancePct'
    | 'minStopDistancePct'
  >,
): Trade[] {
  const byDay = new Map<string, Trade[]>();
  for (const trade of trades.filter((t) => t.inPlay)) {
    const stopDistance = Math.abs(trade.entry - trade.stop) / trade.entry;
    if (
      stopDistance > risk.maxStopDistancePct ||
      stopDistance < risk.minStopDistancePct
    )
      continue;
    byDay.set(trade.date, [...(byDay.get(trade.date) ?? []), trade]);
  }
  const taken: Trade[] = [];
  for (const day of byDay.values()) {
    const today: Trade[] = [];
    const queue = [...day].sort(
      (a, b) =>
        a.time.localeCompare(b.time) ||
        b.openingVolumeRatio - a.openingVolumeRatio,
    );
    for (const trade of queue) {
      if (today.length >= risk.maxTradesPerDay) break;
      const open = today.filter((t) => t.exitTime >= trade.time).length;
      if (open < risk.maxOpenPositions) today.push(trade);
    }
    taken.push(...today);
  }
  return taken;
}

const line = (label: string, s: Summary): string =>
  `  ${label.padEnd(44)} ${String(s.trades).padStart(6)} trades  ${pct(
    s.average,
  ).padStart(8)}  t ${s.t.toFixed(1).padStart(5)}  wins ${s.winPct.toFixed(
    0,
  )}%`;

export function formatReport(
  trades: readonly Trade[],
  risk: Parameters<typeof withinRiskLimits>[1],
  plan: InPlayPlan = inPlayPlan,
): string {
  const inPlay = trades.filter((t) => t.inPlay);
  const gross = (list: readonly Trade[]) =>
    summarise(list.map((t) => ({ date: t.date, pct: t.grossPct })));
  const net = (list: readonly Trade[], slippage = plan.costs.slippagePct) =>
    summarise(netRows(list, slippage, plan));
  const { passed, checks } = verdict(trades, plan);
  return [
    `Stocks in play, ${plan.from} to ${plan.to}, stocks traded: ${
      new Set(inPlay.map((t) => t.symbol)).size
    }`,
    '',
    'Before costs',
    line('In play', gross(inPlay)),
    line('All other breakouts', gross(trades.filter((t) => !t.inPlay))),
    '',
    `After charges and ${plan.costs.slippagePct}% slippage`,
    line('In play', net(inPlay)),
    line('  buys', net(inPlay.filter((t) => t.side === 'BUY'))),
    line('  sells', net(inPlay.filter((t) => t.side === 'SELL'))),
    line('  inside the risk.ts limits', net(withinRiskLimits(trades, risk))),
    '',
    'In play, after charges, at other slippage levels',
    ...plan.costs.alsoShowSlippagePct.map((s) =>
      line(`${s}% slippage`, net(inPlay, s)),
    ),
    '',
    'Pass mark (fixed before the test)',
    ...checks.map(
      (c) => `  ${c.passed ? 'PASS' : 'FAIL'}  ${c.name}: ${c.detail}`,
    ),
    '',
    `RESULT: ${passed ? 'PASSED' : 'FAILED'}`,
  ].join('\n');
}
