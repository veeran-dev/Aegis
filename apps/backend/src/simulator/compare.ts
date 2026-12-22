import { computeCharges, ratesFor } from '../shared/charges';
import type { SimReport } from './observer';

/** One closed simulated trade, after charges. */
export interface TradeResult {
  date: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  setup: string;
  quantity: number;
  entry: number;
  exit?: number;
  exitReason?: string;
  grossPnl: number;
  charges: number;
  netPnl: number;
  /** Net P&L in units of the initial risk (|entry - stop| x quantity). */
  r: number;
}

/** One day of one run (baseline or experiment). */
export interface DayResult {
  date: string;
  symbols: number;
  signals: number;
  approved: number;
  /** Entries that never filled (cancelled or expired). */
  unfilled: number;
  trades: TradeResult[];
  /** Where the funnel stopped, e.g. "signals" when no signal was created. */
  breaksAt?: string;
}

export interface RunTotals {
  days: number;
  signals: number;
  approved: number;
  trades: number;
  wins: number;
  grossPnl: number;
  charges: number;
  netPnl: number;
  totalR: number;
  /** Worst running drop in net P&L across the days, in rupees (<= 0). */
  maxDrawdown: number;
}

const round2 = (value: number): number => Math.round(value * 100) / 100;

/**
 * Closed trades of one simulated day with charges. Exit value is derived from
 * the realized P&L, so partial exits (T1) are covered; brokerage is counted
 * for one exit order, so a split exit may be up to one order's brokerage low.
 */
export function tradeResults(date: string, report: SimReport): TradeResult[] {
  const rate = ratesFor(date);
  const signals = new Map(report.signals.map((s) => [s.id, s]));
  return report.positions
    .filter((p) => p.state === 'CLOSED')
    .map((p) => {
      const entryValue = p.entryPrice * p.quantity;
      const buyValue =
        p.side === 'BUY' ? entryValue : entryValue - p.realizedPnl;
      const sellValue =
        p.side === 'BUY' ? entryValue + p.realizedPnl : entryValue;
      const charges = computeCharges(buyValue, sellValue, rate).total;
      const signal = signals.get(p.signalId);
      const riskPerShare =
        signal?.riskPerShare ?? Math.abs(p.entryPrice - p.stopLoss);
      const risk = riskPerShare * p.quantity;
      const netPnl = round2(p.realizedPnl - charges);
      return {
        date,
        symbol: p.symbol,
        side: p.side,
        setup: signal?.setup ?? 'UNKNOWN',
        quantity: p.quantity,
        entry: p.entryPrice,
        ...(p.exitPrice !== undefined ? { exit: p.exitPrice } : {}),
        ...(p.exitReason !== undefined ? { exitReason: p.exitReason } : {}),
        grossPnl: round2(p.realizedPnl),
        charges,
        netPnl,
        r: risk > 0 ? round2(netPnl / risk) : 0,
      };
    });
}

export function dayResult(
  date: string,
  symbols: number,
  report: SimReport,
  breaksAt: string | undefined,
): DayResult {
  return {
    date,
    symbols,
    signals: report.signals.length,
    approved: report.riskDecisions.filter((d) => d.approved).length,
    unfilled: report.positions.filter((p) => p.state === 'CANCELLED').length,
    trades: tradeResults(date, report),
    ...(breaksAt ? { breaksAt } : {}),
  };
}

export function totals(days: readonly DayResult[]): RunTotals {
  const trades = days.flatMap((d) => d.trades);
  let equity = 0;
  let peak = 0;
  let maxDrawdown = 0;
  for (const day of days) {
    equity += day.trades.reduce((sum, t) => sum + t.netPnl, 0);
    peak = Math.max(peak, equity);
    maxDrawdown = Math.min(maxDrawdown, equity - peak);
  }
  return {
    days: days.length,
    signals: days.reduce((sum, d) => sum + d.signals, 0),
    approved: days.reduce((sum, d) => sum + d.approved, 0),
    trades: trades.length,
    wins: trades.filter((t) => t.netPnl > 0).length,
    grossPnl: round2(trades.reduce((sum, t) => sum + t.grossPnl, 0)),
    charges: round2(trades.reduce((sum, t) => sum + t.charges, 0)),
    netPnl: round2(trades.reduce((sum, t) => sum + t.netPnl, 0)),
    totalR: round2(trades.reduce((sum, t) => sum + t.r, 0)),
    maxDrawdown: round2(maxDrawdown),
  };
}

const pad = (value: string | number, width: number): string =>
  String(value).padStart(width);

/** Fixed-width table: one row per run, the baseline first. */
export function formatTotals(
  rows: ReadonlyArray<{ label: string; totals: RunTotals }>,
): string {
  const header =
    `${'run'.padEnd(28)}${pad('days', 5)}${pad('signals', 9)}${pad(
      'approved',
      10,
    )}` +
    `${pad('trades', 8)}${pad('win%', 6)}${pad('gross ₹', 11)}${pad(
      'charges ₹',
      11,
    )}` +
    `${pad('net ₹', 11)}${pad('net R', 8)}${pad('max DD ₹', 11)}`;
  const lines = rows.map(({ label, totals: t }) => {
    const winPct = t.trades > 0 ? Math.round((t.wins / t.trades) * 100) : 0;
    return (
      `${label.padEnd(28)}${pad(t.days, 5)}${pad(t.signals, 9)}${pad(
        t.approved,
        10,
      )}` +
      `${pad(t.trades, 8)}${pad(winPct, 6)}${pad(t.grossPnl.toFixed(2), 11)}` +
      `${pad(t.charges.toFixed(2), 11)}${pad(t.netPnl.toFixed(2), 11)}` +
      `${pad(t.totalR.toFixed(2), 8)}${pad(t.maxDrawdown.toFixed(2), 11)}`
    );
  });
  return [header, ...lines].join('\n');
}
