import { analyticsConfig } from '../config/costs';
import type { Dimension, EquityPoint, Summary, TradeFact } from './types';

const sum = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0);
const mean = (values: readonly number[]): number =>
  values.length ? sum(values) / values.length : 0;

export function longestStreak<T>(
  items: readonly T[],
  test: (item: T) => boolean,
): number {
  let best = 0;
  let current = 0;
  for (const item of items) {
    current = test(item) ? current + 1 : 0;
    best = Math.max(best, current);
  }
  return best;
}

/** Trades must be in closing order for the losing streak to be meaningful. */
export function summarize(trades: readonly TradeFact[]): Summary {
  const wins = trades.filter((t) => t.netPnl > 0);
  const losses = trades.filter((t) => t.netPnl <= 0);
  const grossWin = sum(wins.map((t) => t.netPnl));
  const grossLoss = Math.abs(sum(losses.map((t) => t.netPnl)));
  const grossPnl = sum(trades.map((t) => t.grossPnl));
  const totalCosts = sum(trades.map((t) => t.costs.total));
  const edge = sum(trades.map((t) => Math.abs(t.grossPnl)));
  return {
    n: trades.length,
    winRate: trades.length ? wins.length / trades.length : 0,
    avgWinR: mean(wins.map((t) => t.rMultiple)),
    avgLossR: mean(losses.map((t) => t.rMultiple)),
    expectancyR: mean(trades.map((t) => t.rMultiple)),
    expectancyInr: mean(trades.map((t) => t.netPnl)),
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
    netPnl: sum(trades.map((t) => t.netPnl)),
    grossPnl,
    totalCosts,
    costDrag: edge > 0 ? totalCosts / edge : null,
    totalSlippage: sum(trades.map((t) => t.slippageCost)),
    longestLosingStreak: longestStreak(trades, (t) => t.netPnl <= 0),
    avgHoldingMinutes: mean(trades.map((t) => t.holdingMinutes)),
    lowSample: trades.length < analyticsConfig.lowSampleTrades,
  };
}

/** Daily equity curve and drawdown from net P&L per trade date. */
export function equityCurve(
  trades: readonly TradeFact[],
  startingCapital: number,
): EquityPoint[] {
  const byDay = new Map<string, number>();
  for (const trade of trades) {
    byDay.set(
      trade.tradeDate,
      (byDay.get(trade.tradeDate) ?? 0) + trade.netPnl,
    );
  }
  let equity = startingCapital;
  let peak = startingCapital;
  return [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, netPnl]) => {
      equity += netPnl;
      peak = Math.max(peak, equity);
      return {
        date,
        netPnl,
        equity,
        drawdown: equity - peak,
        drawdownPct: ((equity - peak) / peak) * 100,
      };
    });
}

export const maxDrawdown = (
  curve: readonly EquityPoint[],
): { amount: number; pct: number } => ({
  amount: Math.min(0, ...curve.map((point) => point.drawdown)),
  pct: Math.min(0, ...curve.map((point) => point.drawdownPct)),
});

/** Approximate annualised Sharpe from daily net P&L; null with under two days. */
export function dailySharpe(curve: readonly EquityPoint[]): number | null {
  if (curve.length < 2) return null;
  const days = curve.map((point) => point.netPnl);
  const average = mean(days);
  const variance =
    sum(days.map((day) => (day - average) ** 2)) / (days.length - 1);
  const deviation = Math.sqrt(variance);
  return deviation > 0
    ? (average / deviation) * Math.sqrt(analyticsConfig.tradingDaysPerYear)
    : null;
}

export interface BreakdownRow {
  key: string;
  summary: Summary;
}

/** One summary per value of the dimension, biggest net P&L first. */
export function breakdown(
  trades: readonly TradeFact[],
  by: Dimension,
): BreakdownRow[] {
  const groups = new Map<string, TradeFact[]>();
  for (const trade of trades) {
    const key = String(trade[by]);
    groups.set(key, [...(groups.get(key) ?? []), trade]);
  }
  return [...groups.entries()]
    .map(([key, group]) => ({ key, summary: summarize(group) }))
    .sort((a, b) => b.summary.netPnl - a.summary.netPnl);
}
