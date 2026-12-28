import { formatIst } from '../clock/ist';
import { computeCharges, ratesFor } from '../shared/charges';
import type { FilteredStock, SimReport } from './observer';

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
  /** IST times, HH:MM. */
  entryTime?: string;
  exitTime?: string;
  /** The stop the signal started with. */
  initialStop?: number;
}

/** A signal the risk manager refused, with the checks it failed. */
export interface RejectedSignal {
  time: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  setup: string;
  entry: number;
  stopLoss: number;
  sizeMultiplier: number;
  /** e.g. "COST_TO_RISK: charges ₹53.30, risk ₹250.00, 0.2132R <= 0.15R". */
  failed: string[];
  /** The penalty score line, when the rules recorded one. */
  score?: string;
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
  rejected: RejectedSignal[];
  /** Stocks the scanner's filters left out for the day. */
  filtered: FilteredStock[];
  /** Why the checks at each 5-minute candle gave no signal, with counts. */
  skipReasons: Record<string, number>;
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

const hhmm = (date: Date): string => formatIst(date).slice(11, 16);
const round2 = (value: number): number => Math.round(value * 100) / 100;

/**
 * Closed trades of one simulated day with charges. Exit value is derived from
 * the realized P&L, so partial exits (T1) are covered; brokerage is counted
 * for one exit order, so a split exit may be up to one order's brokerage low.
 */
export function tradeResults(
  date: string,
  report: Pick<SimReport, 'signals' | 'positions'>,
): TradeResult[] {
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
        entryTime: hhmm(p.openedAt),
        ...(p.closedAt ? { exitTime: hhmm(p.closedAt) } : {}),
        ...(signal ? { initialStop: signal.stopLoss } : {}),
      };
    });
}

function rejectedSignals(report: SimReport): RejectedSignal[] {
  const signals = new Map(report.signals.map((s) => [s.id, s]));
  return report.riskDecisions.flatMap((d) => {
    const s = signals.get(d.signalId);
    if (d.approved || !s) return [];
    const score = s.rules.find(
      (r) => r.id === 'SCORE' || r.id === 'SCORE_SHADOW',
    );
    return [
      {
        time: hhmm(s.createdAt),
        symbol: s.symbol,
        side: s.side,
        setup: s.setup,
        entry: s.entry,
        stopLoss: s.stopLoss,
        sizeMultiplier: s.sizeMultiplier,
        failed: d.checks
          .filter((c) => !c.passed)
          .map((c) => `${c.id}: ${c.detail}`),
        ...(score ? { score: score.detail } : {}),
      },
    ];
  });
}

/** One readable block per rejected signal. */
export function formatRejected(date: string, r: RejectedSignal): string {
  return [
    `  ${date} ${r.time} ${r.symbol} ${r.side} ${r.setup} entry ${r.entry} stop ${r.stopLoss} size x${r.sizeMultiplier}`,
    ...r.failed.map((f) => `      ${f}`),
    ...(r.score ? [`      score: ${r.score}`] : []),
  ].join('\n');
}

/** Approved entries that expired or were cancelled without any fill. */
function unfilledEntries(report: SimReport): number {
  const entries = new Map(
    report.orders.filter((o) => o.kind === 'ENTRY').map((o) => [o.id, o]),
  );
  return [...entries.values()].filter(
    (o) => o.status === 'CANCELLED' && o.filledQty === 0,
  ).length;
}

/** What the layer in a skip reason ("L2 ...") means, in the order checked. */
const LAYER_TEXT = [
  'outside entry hours or a safety gate',
  'Nifty direction unclear',
  'stock has no direction that Nifty allows',
  'no setup formed',
];
const LATE_SKIP = 'setup found but refused';

/** Skip counts in plain words, e.g. "no setup formed 475". Empty without checks. */
export function explainSkips(
  skipReasons: Readonly<Record<string, number>>,
): string {
  const groups = new Map<string, number>();
  const late = new Map<string, number>();
  for (const [key, count] of Object.entries(skipReasons)) {
    const [, layer, reason] = /^L(\d+) (.*)$/.exec(key) ?? ['', '9', key];
    const text = LAYER_TEXT[Number(layer)] ?? LATE_SKIP;
    groups.set(text, (groups.get(text) ?? 0) + count);
    if (text === LATE_SKIP) late.set(reason, (late.get(reason) ?? 0) + count);
  }
  return [...LAYER_TEXT, LATE_SKIP]
    .filter((text) => groups.has(text))
    .map((text) => {
      const details = [...late]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([reason, count]) => `${reason} ${count}`);
      return (
        `${text} ${groups.get(text)}` +
        (text === LATE_SKIP ? ` (${details.join('; ')})` : '')
      );
    })
    .join(', ');
}

/** "3 of 12 stocks left out ...", one stock per line; empty when none were. */
export function formatFiltered(
  day: Pick<DayResult, 'symbols' | 'filtered'>,
): string {
  if (day.filtered.length === 0) return '';
  return [
    `  ${day.filtered.length} of ${day.symbols} stocks left out by the scanner's filters:`,
    ...day.filtered.map((f) => `      ${f.symbol}: ${f.reason}`),
  ].join('\n');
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
    unfilled: unfilledEntries(report),
    trades: tradeResults(date, report),
    rejected: rejectedSignals(report),
    filtered: report.filtered,
    skipReasons: report.skipReasons,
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
