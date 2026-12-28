import { describeRule, ruleLabel, setupLabel } from '../analytics/ruleGlossary';
import {
  totals,
  type DayResult,
  type RejectedSignal,
  type RunTotals,
  type TradeResult,
} from './compare';
import {
  FUNNEL_STAGES,
  funnelBreak,
  type Funnel,
  type SimReport,
} from './observer';

/** Below this many trades a result says little about the setup. */
export const ENOUGH_TRADES = 100;
const TOP_BLOCKERS = 12;

const round2 = (value: number): number => Math.round(value * 100) / 100;
const rupees = (value: number): string =>
  `${value < 0 ? '-' : ''}₹${Math.abs(Math.round(value)).toLocaleString(
    'en-IN',
  )}`;
const plural = (count: number, word: string): string =>
  `${count} ${word}${count === 1 ? '' : 's'}`;

export interface GroupRow {
  name: string;
  trades: number;
  wins: number;
  netPnl: number;
  r: number;
}

export interface CountRow {
  label: string;
  /** Setup the rule belongs to, for rule counts. */
  setup?: string;
  count: number;
}

/** Everything the screen shows about one side of a comparison. */
export interface SetupAnalysis {
  totals: RunTotals;
  /** Average net R per trade; 0 without trades. */
  averageR: number;
  averageWin: number;
  averageLoss: number;
  unfilled: number;
  days: Array<{ date: string; trades: number; netPnl: number }>;
  trades: Array<TradeResult & { setupLabel: string }>;
  bySetup: GroupRow[];
  bySymbol: GroupRow[];
  byExit: GroupRow[];
  rejected: Array<RejectedSignal & { date: string; setupLabel: string }>;
  /** Risk checks that refused signals; one signal can fail several. */
  rejectReasons: CountRow[];
  /** Entry rules that failed most often, once per stock and 5-minute candle. */
  blockers: CountRow[];
  funnel: Funnel;
  /** What the numbers mean, most important first. */
  findings: string[];
}

export const EXIT_LABELS: Readonly<Record<string, string>> = {
  STOP: 'Stop hit',
  T1: 'First target',
  TARGET: 'Final target',
  SQUARE_OFF: 'Closed at 15:15',
  KILL_SWITCH: 'Kill switch',
  VWAP_LOST: 'Crossed back over VWAP',
  TIME_STOP: 'No progress (time stop)',
  NEWS: 'News',
  TRAIL: 'Trailing stop',
  VOLUME: 'Heavy volume against the trade',
  UNPROTECTED: 'Stop could not be placed',
};

function groupTrades(
  trades: readonly TradeResult[],
  nameOf: (trade: TradeResult) => string,
): GroupRow[] {
  const groups = new Map<string, TradeResult[]>();
  for (const trade of trades) {
    const name = nameOf(trade);
    groups.set(name, [...(groups.get(name) ?? []), trade]);
  }
  return [...groups]
    .map(([name, list]) => ({
      name,
      trades: list.length,
      wins: list.filter((t) => t.netPnl > 0).length,
      netPnl: round2(list.reduce((sum, t) => sum + t.netPnl, 0)),
      r: round2(list.reduce((sum, t) => sum + t.r, 0)),
    }))
    .sort((a, b) => b.netPnl - a.netPnl);
}

const ranked = (counts: ReadonlyMap<string, CountRow>): CountRow[] =>
  [...counts.values()].sort((a, b) => b.count - a.count);

function add(counts: Map<string, CountRow>, key: string, row: CountRow): void {
  const known = counts.get(key);
  if (known) known.count += row.count;
  else counts.set(key, { ...row });
}

const average = (values: readonly number[]): number =>
  values.length === 0
    ? 0
    : round2(values.reduce((sum, v) => sum + v, 0) / values.length);

export function analyseSetup(
  days: readonly DayResult[],
  reports: ReadonlyArray<Pick<SimReport, 'funnel' | 'blockers'>>,
): SetupAnalysis {
  const trades = days.flatMap((d) => d.trades);
  const sum = totals(days);
  const rejected = days.flatMap((d) =>
    d.rejected.map((r) => ({
      ...r,
      date: d.date,
      setupLabel: setupLabel(r.setup),
    })),
  );
  const reasons = new Map<string, CountRow>();
  for (const signal of rejected) {
    for (const failed of signal.failed) {
      const id = failed.split(':')[0];
      add(reasons, id, { label: ruleLabel(id), count: 1 });
    }
  }
  const blockers = new Map<string, CountRow>();
  const funnel = Object.fromEntries(
    FUNNEL_STAGES.map((stage) => [
      stage,
      reports.reduce((total, r) => total + r.funnel[stage], 0),
    ]),
  ) as Funnel;
  for (const report of reports) {
    for (const [setup, rules] of Object.entries(report.blockers)) {
      for (const [id, count] of Object.entries(rules)) {
        add(blockers, `${setup} ${id}`, {
          label: ruleLabel(id),
          setup: setup === 'FILTERS' ? 'Final filters' : setupLabel(setup),
          count,
        });
      }
    }
  }
  const analysis = {
    totals: sum,
    averageR: average(trades.map((t) => t.r)),
    averageWin: average(
      trades.filter((t) => t.netPnl > 0).map((t) => t.netPnl),
    ),
    averageLoss: average(
      trades.filter((t) => t.netPnl <= 0).map((t) => t.netPnl),
    ),
    unfilled: days.reduce((total, d) => total + d.unfilled, 0),
    days: days.map((d) => ({
      date: d.date,
      trades: d.trades.length,
      netPnl: round2(d.trades.reduce((total, t) => total + t.netPnl, 0)),
    })),
    trades: trades.map((t) => ({
      ...t,
      ...(t.exitReason
        ? { exitReason: EXIT_LABELS[t.exitReason] ?? t.exitReason }
        : {}),
      setupLabel: setupLabel(t.setup),
    })),
    bySetup: groupTrades(trades, (t) => setupLabel(t.setup)),
    bySymbol: groupTrades(trades, (t) => t.symbol.replace('NSE:', '')),
    byExit: groupTrades(
      trades,
      (t) => EXIT_LABELS[t.exitReason ?? ''] ?? t.exitReason ?? 'Unknown',
    ),
    rejected: rejected.map((r) => ({
      ...r,
      failed: r.failed.map((text) => {
        const [id, ...detail] = text.split(': ');
        return describeRule(id, detail.join(': '));
      }),
    })),
    rejectReasons: ranked(reasons),
    blockers: ranked(blockers).slice(0, TOP_BLOCKERS),
    funnel,
  };
  return { ...analysis, findings: findings(analysis) };
}

/** Where signals were lost when there is no trade to talk about. */
function whyNoTrades(a: Omit<SetupAnalysis, 'findings'>): string {
  const { signals, approved } = a.totals;
  if (signals === 0) {
    const stage = funnelBreak(a.funnel);
    const reason =
      stage === 'regimeOk'
        ? 'Nifty never allowed a direction.'
        : stage === 'biasOk'
        ? 'No stock had a clear direction that matched Nifty.'
        : a.blockers[0]
        ? `The rule that failed most was “${a.blockers[0].label}”.`
        : 'No entry was even checked.';
    return `No trades, because no entry signal appeared. ${reason}`;
  }
  if (approved === 0) {
    return `No trades. ${plural(
      signals,
      'signal',
    )} appeared, but the risk checks in risk.ts rejected all of them, most often for “${
      a.rejectReasons[0]?.label ?? 'an unknown reason'
    }”.`;
  }
  return `No trades. ${plural(
    approved,
    'signal',
  )} passed the risk checks, but price never reached the entry before the order expired.`;
}

function findings(a: Omit<SetupAnalysis, 'findings'>): string[] {
  const t = a.totals;
  if (t.trades === 0) return [whyNoTrades(a)];
  const out = [
    `${t.netPnl >= 0 ? 'Made' : 'Lost'} ${rupees(
      Math.abs(t.netPnl),
    )} after charges in ${plural(t.trades, 'trade')} over ${plural(
      t.days,
      'day',
    )}. ${t.wins} won.`,
  ];
  if (t.grossPnl > 0 && t.netPnl <= 0) {
    out.push(
      `It was ${rupees(t.grossPnl)} up before charges. Charges of ${rupees(
        t.charges,
      )} turned that into a loss.`,
    );
  }
  const best = Math.max(...a.trades.map((trade) => trade.netPnl));
  if (t.netPnl > 0 && t.trades > 1 && t.netPnl - best <= 0) {
    out.push('One trade made all of the profit. Without it, this lost money.');
  }
  if (a.rejectReasons[0] && a.rejected.length > t.trades) {
    out.push(
      `The risk checks rejected ${plural(
        a.rejected.length,
        'signal',
      )}, most often for “${a.rejectReasons[0].label}”.`,
    );
  }
  if (t.trades < ENOUGH_TRADES) {
    out.push(
      `${plural(
        t.trades,
        'trade',
      )} is too few to trust. Look for the same result over at least ${ENOUGH_TRADES}, on days you did not use to choose the settings.`,
    );
  }
  return out;
}
