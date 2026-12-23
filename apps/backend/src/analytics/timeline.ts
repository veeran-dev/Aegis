import { LAST_RULE, setupOf, WINDOW_RULES } from '../signal-engine/ruleGroups';
import { describeRule, ruleLabel, setupLabel } from './ruleGlossary';

/**
 * One stock's day as a readable timeline: why it was picked, how the regime
 * and its bias changed, what each 5-minute check concluded (repeats merged),
 * near misses, signals, risk decisions, fills, stop moves, exits and news.
 * Pure: the repository loads the rows, the dashboard renders the result.
 */

export interface RuleResultRow {
  id: string;
  passed: boolean;
  required?: boolean;
  detail?: string;
}

export interface EvaluationRow {
  ts: Date;
  layer: number;
  regime: string;
  bias: string;
  setupTried: string[];
  results: RuleResultRow[];
  outcome: 'SKIPPED' | 'SIGNAL';
  reason?: string;
}

export interface PickRow {
  selected: boolean;
  rank?: number;
  score: number;
  relVolume?: number;
  gapPct?: number;
  avgRangePct?: number;
  newsScore: number;
  sector?: string;
  excludedReason?: string;
  skippedReason?: string;
  decidedAt: Date;
}

export interface SignalRow {
  id: string;
  ts: Date;
  side: 'BUY' | 'SELL';
  setup: string;
  entry: number;
  stopLoss: number;
  riskPerShare: number;
  t1: number;
  t2: number;
}

export interface RiskRow {
  signalId: string;
  ts: Date;
  approved: boolean;
  quantity: number;
  checks: RuleResultRow[];
}

export interface OrderRow {
  id: string;
  signalId: string;
  kind: 'ENTRY' | 'STOP' | 'TARGET' | 'SQUARE_OFF';
  side: 'BUY' | 'SELL';
  status: string;
  quantity: number;
  filledQty: number;
  avgPrice?: number;
  updatedAt: Date;
}

export interface PositionRow {
  id: string;
  signalId: string;
  side: 'BUY' | 'SELL';
  quantity: number;
  entryPrice: number;
  stopLoss: number;
  t1: number;
  t2: number;
  exitPrice?: number;
  exitReason?: string;
  realizedPnl: number;
  openedAt: Date;
  closedAt?: Date;
}

export interface StopMoveRow {
  positionId: string;
  ts: Date;
  stopLoss: number;
}

export interface NewsRow {
  id: string;
  ts: Date;
  category: string;
  sentiment: number;
  impact: string;
  summary: string;
}

export interface TimelineInput {
  symbol: string;
  date: string;
  pick?: PickRow;
  evaluations: EvaluationRow[];
  signals: SignalRow[];
  risk: RiskRow[];
  orders: OrderRow[];
  positions: PositionRow[];
  stopMoves: StopMoveRow[];
  news: NewsRow[];
  openingRange?: { high: number; low: number };
}

export type TimelineKind =
  | 'pick'
  | 'regime'
  | 'bias'
  | 'checks'
  | 'near_miss'
  | 'signal'
  | 'risk_approved'
  | 'risk_rejected'
  | 'entry'
  | 'entry_unfilled'
  | 'stop_moved'
  | 'exit'
  | 'news';

export type MarkerKind =
  | 'bias'
  | 'near_miss'
  | 'signal'
  | 'signal_rejected'
  | 'entry'
  | 'exit'
  | 'stop'
  | 'news';

export interface TimelineEvent {
  id: string;
  kind: TimelineKind;
  /** When it happened (ISO); for merged checks the first one. */
  at: string;
  /** Last merged check (ISO), when several were merged. */
  until?: string;
  /** How many 5-minute checks were merged into this row. */
  count?: number;
  /** Start of the 5-minute candle the event belongs to (ISO), for markers. */
  candle: string;
  title: string;
  details: string[];
  tone: 'neutral' | 'info' | 'warn' | 'bad' | 'good';
  marker?: MarkerKind;
  side?: 'BUY' | 'SELL';
  price?: number;
}

export const FUNNEL_STAGES = [
  ['evaluated', 'Checked'],
  ['passedGates', 'Gates open'],
  ['regimeOk', 'Regime OK'],
  ['biasOk', 'Direction OK'],
  ['setupFired', 'Setup fired'],
  ['signals', 'Signal'],
  ['approved', 'Risk OK'],
  ['filled', 'Entered'],
  ['closed', 'Closed'],
] as const;

export type FunnelKey = (typeof FUNNEL_STAGES)[number][0];

export interface StockTimeline {
  symbol: string;
  date: string;
  funnel: Record<FunnelKey, number>;
  /** Label of the first stage nothing got past, if any check ran. */
  stoppedAt?: string;
  events: TimelineEvent[];
  overlays: {
    openingRange?: { high: number; low: number; from: string; to: string };
    positions: Array<{
      side: 'BUY' | 'SELL';
      entry: number;
      stop: number;
      t1: number;
      t2: number;
      from: string;
      to?: string;
    }>;
  };
}

const FIVE_MIN = 5 * 60_000;

/** Start of the 5-minute candle `ts` falls in. */
const candleOf = (ts: Date): string =>
  new Date(Math.floor(ts.getTime() / FIVE_MIN) * FIVE_MIN).toISOString();

/**
 * A check runs just after its candle closes (09:30:01 checks the 09:25-09:30
 * candle), so it belongs to the candle that started five minutes earlier.
 */
const checkedCandleOf = (ts: Date): string =>
  candleOf(new Date(ts.getTime() - FIVE_MIN));

const failedRequired = (results: readonly RuleResultRow[]) =>
  results.filter((r) => !r.passed && r.required !== false);

const fmt = (x: number) =>
  Number.isFinite(x)
    ? x.toLocaleString('en-IN', { maximumFractionDigits: 2 })
    : '-';

/** Lower-cases the first letter of a sentence, but not an abbreviation ("RSI ..."). */
const lcFirst = (text: string) =>
  /^[A-Z][a-z]/.test(text) ? text[0].toLowerCase() + text.slice(1) : text;

const sideWord = (side: 'BUY' | 'SELL') => (side === 'BUY' ? 'long' : 'short');

const prettyRegime = (regime: string) =>
  regime.toLowerCase().replace(/_/g, ' ');

/** The first failed required rule of each setup that was tried. */
function setupBlockers(e: EvaluationRow): Array<[string, RuleResultRow]> {
  const blockers = new Map<string, RuleResultRow>();
  for (const r of failedRequired(e.results)) {
    const setup = setupOf(r.id);
    if (!setup || setup === 'FILTERS' || blockers.has(setup)) continue;
    blockers.set(setup, r);
  }
  return [...blockers];
}

/** A fully checked setup that failed exactly one rule (not a window rule). */
function nearMiss(e: EvaluationRow): [string, RuleResultRow] | undefined {
  if (e.outcome === 'SIGNAL') return undefined;
  const ids = new Set(e.results.map((r) => r.id));
  const failed = failedRequired(e.results);
  for (const [setup, last] of Object.entries(LAST_RULE)) {
    if (!ids.has(last)) continue;
    const mine = failed.filter((r) => setupOf(r.id) === setup);
    if (mine.length === 1 && !WINDOW_RULES.has(mine[0].id)) {
      return [setup, mine[0]];
    }
  }
  return undefined;
}

/** What a skipped check concluded, as a title, detail lines and a merge key. */
function summarise(e: EvaluationRow): {
  key: string;
  title: string;
  details: string[];
} {
  const failed = failedRequired(e.results);
  if (e.layer === 0) {
    const gates = failed.filter((r) => r.id.startsWith('G'));
    return {
      key: `gates:${gates.map((g) => g.id).join(',')}`,
      title: gates.length
        ? gates.map((g) => ruleLabel(g.id)).join('; ')
        : e.reason ?? 'Gates closed',
      details: gates.map((g) => describeRule(g.id, g.detail)),
    };
  }
  if (e.layer === 3) {
    const blockers = setupBlockers(e).filter(
      ([, r]) => !WINDOW_RULES.has(r.id),
    );
    if (blockers.length === 0) {
      return {
        key: 'setup:none',
        title: 'No setup in its time window',
        details: [],
      };
    }
    return {
      key: `setup:${blockers.map(([, r]) => r.id).join(',')}`,
      title: `No setup: ${blockers
        .map(([s, r]) => `${setupLabel(s)} – ${lcFirst(ruleLabel(r.id))}`)
        .join('; ')}`,
      details: blockers.map(
        ([s, r]) => `${setupLabel(s)}: ${describeRule(r.id, r.detail)}`,
      ),
    };
  }
  if (e.layer === 4 || e.layer === 5 || e.layer === 6) {
    const relevant = failed.filter((r) => /^([FST]\d|SCORE$)/.test(r.id));
    return {
      key: `L${e.layer}:${relevant.map((r) => r.id).join(',')}`,
      title: relevant.length
        ? `Setup fired, blocked: ${relevant
            .map((r) => lcFirst(ruleLabel(r.id)))
            .join('; ')}`
        : e.reason ?? 'Blocked',
      details: relevant.map((r) => describeRule(r.id, r.detail)),
    };
  }
  // Layers 1-2: regime or direction.
  const reason = e.reason ?? 'Not tradable';
  return {
    key: `L${e.layer}:${reason}`,
    title:
      e.layer === 2 && e.bias === 'NONE'
        ? `No clear direction for the stock (Nifty ${prettyRegime(e.regime)})`
        : reason,
    details: e.reason ? [e.reason] : [],
  };
}

/** Shadow mode: what penalty scoring would have decided for this check. */
const shadowLine = (e: EvaluationRow): string[] =>
  e.results
    .filter((r) => r.id === 'SCORE_SHADOW')
    .map((r) => describeRule(r.id, r.detail));

function funnelOf(input: TimelineInput): Record<FunnelKey, number> {
  const funnel = Object.fromEntries(
    FUNNEL_STAGES.map(([key]) => [key, 0]),
  ) as Record<FunnelKey, number>;
  for (const e of input.evaluations) {
    const signal = e.outcome === 'SIGNAL';
    funnel.evaluated += 1;
    if (signal || e.layer >= 1) funnel.passedGates += 1;
    if (signal || e.layer >= 2) funnel.regimeOk += 1;
    if (signal || e.layer >= 3) funnel.biasOk += 1;
    if (signal || e.layer >= 4) funnel.setupFired += 1;
  }
  funnel.signals = input.signals.length;
  funnel.approved = input.risk.filter((r) => r.approved).length;
  funnel.filled = input.positions.length;
  funnel.closed = input.positions.filter((p) => p.closedAt).length;
  return funnel;
}

export function buildTimeline(input: TimelineInput): StockTimeline {
  const events: TimelineEvent[] = [];
  const push = (e: Omit<TimelineEvent, 'id'>) =>
    events.push({ ...e, id: `${e.kind}-${e.at}-${events.length}` });

  if (input.pick) {
    const p = input.pick;
    const factors = [
      p.relVolume !== undefined ? `relative volume ${fmt(p.relVolume)}x` : '',
      p.gapPct !== undefined ? `gap ${fmt(p.gapPct)}%` : '',
      p.avgRangePct !== undefined ? `daily range ${fmt(p.avgRangePct)}%` : '',
      p.newsScore ? `news ${fmt(p.newsScore)}` : '',
      p.sector ? `sector ${p.sector.toLowerCase()}` : '',
    ].filter(Boolean);
    push({
      kind: 'pick',
      at: p.decidedAt.toISOString(),
      candle: candleOf(p.decidedAt),
      title: p.selected
        ? `Picked by the scanner (#${p.rank ?? '-'}, score ${fmt(p.score)})`
        : `Not picked: ${
            p.excludedReason ?? p.skippedReason ?? 'ranked too low'
          }`,
      details: factors,
      tone: p.selected ? 'info' : 'neutral',
    });
  }

  // Checks in time order: regime and bias changes, merged runs, near misses.
  const evaluations = [...input.evaluations].sort(
    (a, b) => a.ts.getTime() - b.ts.getTime(),
  );
  let regime: string | undefined;
  let bias: string | undefined;
  let run: (TimelineEvent & { key: string }) | undefined;
  const closeRun = () => {
    if (run) {
      const { key: _key, ...event } = run;
      void _key;
      events.push(event);
    }
    run = undefined;
  };
  for (const e of evaluations) {
    const at = e.ts.toISOString();
    if (e.regime !== regime) {
      closeRun();
      push({
        kind: 'regime',
        at,
        candle: checkedCandleOf(e.ts),
        title:
          e.regime === 'UNKNOWN'
            ? 'Nifty regime not known yet'
            : `Nifty regime: ${prettyRegime(e.regime)}`,
        details: regime ? [`was ${prettyRegime(regime)}`] : [],
        tone: 'neutral',
      });
      regime = e.regime;
    }
    if (e.bias !== bias) {
      closeRun();
      const first = bias === undefined;
      push({
        kind: 'bias',
        at,
        candle: checkedCandleOf(e.ts),
        title:
          e.bias === 'NONE'
            ? first
              ? 'No direction for the stock yet (bias none)'
              : 'Stock direction lost (bias none)'
            : `Stock direction: ${e.bias.toLowerCase()}`,
        details: bias ? [`was ${bias.toLowerCase()}`] : [],
        tone: e.bias === 'NONE' ? 'neutral' : 'info',
        // Starting with no direction is not an event worth a chart marker.
        ...(first && e.bias === 'NONE' ? {} : { marker: 'bias' as const }),
      });
      bias = e.bias;
    }
    if (e.outcome === 'SIGNAL') {
      closeRun();
      continue; // the signal row says it
    }
    const miss = nearMiss(e);
    if (miss) {
      closeRun();
      const [setup, rule] = miss;
      push({
        kind: 'near_miss',
        at,
        candle: checkedCandleOf(e.ts),
        title: `Near miss: ${setupLabel(setup)} – ${lcFirst(
          ruleLabel(rule.id),
        )}`,
        details: [
          describeRule(rule.id, rule.detail),
          'every other rule of this setup passed',
          ...shadowLine(e),
        ],
        tone: 'warn',
        marker: 'near_miss',
      });
      continue;
    }
    const summary = summarise(e);
    const { title } = summary;
    // Checks where a scored setup fired stay separate from those without one.
    const shadow = shadowLine(e);
    const key = shadow.length ? `${summary.key}:scored` : summary.key;
    const details = [...summary.details, ...shadow];
    if (run && run.key === key) {
      run.count = (run.count ?? 1) + 1;
      run.until = at;
      run.details = details; // the latest values
      continue;
    }
    closeRun();
    run = {
      key,
      id: `checks-${at}-${events.length}`,
      kind: 'checks',
      at,
      count: 1,
      candle: checkedCandleOf(e.ts),
      title,
      details,
      tone: 'neutral',
    };
  }
  closeRun();

  const riskBySignal = new Map(input.risk.map((r) => [r.signalId, r]));
  for (const s of input.signals) {
    const risk = riskBySignal.get(s.id);
    push({
      kind: 'signal',
      at: s.ts.toISOString(),
      candle: checkedCandleOf(s.ts),
      title: `Signal: ${setupLabel(s.setup)}, ${sideWord(s.side)}`,
      details: [
        `entry ${fmt(s.entry)}, stop ${fmt(s.stopLoss)} (risk ${fmt(
          s.riskPerShare,
        )} per share)`,
        `targets ${fmt(s.t1)} and ${fmt(s.t2)}`,
      ],
      tone: 'info',
      marker: risk && !risk.approved ? 'signal_rejected' : 'signal',
      side: s.side,
      price: s.entry,
    });
    if (!risk) continue;
    const failed = failedRequired(risk.checks);
    push({
      kind: risk.approved ? 'risk_approved' : 'risk_rejected',
      at: risk.ts.toISOString(),
      candle: candleOf(risk.ts),
      title: risk.approved
        ? `Risk approved: ${risk.quantity} shares, ₹${fmt(
            risk.quantity * s.riskPerShare,
          )} at risk`
        : `Risk rejected: ${
            failed.map((c) => lcFirst(ruleLabel(c.id))).join('; ') ||
            'see checks'
          }`,
      details: risk.approved
        ? []
        : failed.map((c) => describeRule(c.id, c.detail)),
      tone: risk.approved ? 'good' : 'bad',
    });
  }

  const signalById = new Map(input.signals.map((s) => [s.id, s]));
  for (const o of input.orders.filter((x) => x.kind === 'ENTRY')) {
    const filled = o.filledQty > 0 && o.avgPrice !== undefined;
    if (filled) continue; // the position row reports the entry
    if (!['CANCELLED', 'EXPIRED', 'REJECTED'].includes(o.status)) continue;
    push({
      kind: 'entry_unfilled',
      at: o.updatedAt.toISOString(),
      candle: candleOf(o.updatedAt),
      title: `Entry not filled (${o.status.toLowerCase()})`,
      details: [],
      tone: 'neutral',
    });
  }

  const movesByPosition = new Map<string, StopMoveRow[]>();
  for (const m of [...input.stopMoves].sort(
    (a, b) => a.ts.getTime() - b.ts.getTime(),
  )) {
    movesByPosition.set(m.positionId, [
      ...(movesByPosition.get(m.positionId) ?? []),
      m,
    ]);
  }
  const positionLines: StockTimeline['overlays']['positions'] = [];
  for (const p of input.positions) {
    const signal = signalById.get(p.signalId);
    const initialStop = signal?.stopLoss ?? p.stopLoss;
    push({
      kind: 'entry',
      at: p.openedAt.toISOString(),
      candle: candleOf(p.openedAt),
      title: `Entered ${sideWord(p.side)}: ${p.quantity} @ ${fmt(
        p.entryPrice,
      )}`,
      details: [
        `stop ${fmt(initialStop)}, targets ${fmt(p.t1)} and ${fmt(p.t2)}`,
      ],
      tone: 'info',
      marker: 'entry',
      side: p.side,
      price: p.entryPrice,
    });
    let stop = initialStop;
    for (const m of movesByPosition.get(p.id) ?? []) {
      if (m.stopLoss === stop) continue;
      push({
        kind: 'stop_moved',
        at: m.ts.toISOString(),
        candle: candleOf(m.ts),
        title: `Stop moved to ${fmt(m.stopLoss)}`,
        details: [`was ${fmt(stop)}`],
        tone: 'neutral',
        marker: 'stop',
        price: m.stopLoss,
      });
      stop = m.stopLoss;
    }
    if (p.closedAt) {
      const risk =
        (signal?.riskPerShare ?? Math.abs(p.entryPrice - initialStop)) *
        p.quantity;
      const r = risk > 0 ? p.realizedPnl / risk : 0;
      push({
        kind: 'exit',
        at: p.closedAt.toISOString(),
        candle: candleOf(p.closedAt),
        title: `Exited @ ${fmt(p.exitPrice ?? Number.NaN)} (${(
          p.exitReason ?? 'exit'
        )
          .toLowerCase()
          .replace(/_/g, ' ')})`,
        details: [
          `P&L ₹${fmt(p.realizedPnl)} before charges, ${r >= 0 ? '+' : ''}${fmt(
            r,
          )}R`,
        ],
        tone: p.realizedPnl >= 0 ? 'good' : 'bad',
        marker: 'exit',
        side: p.side,
        ...(p.exitPrice !== undefined ? { price: p.exitPrice } : {}),
      });
    }
    positionLines.push({
      side: p.side,
      entry: p.entryPrice,
      stop: initialStop,
      t1: p.t1,
      t2: p.t2,
      from: p.openedAt.toISOString(),
      ...(p.closedAt ? { to: p.closedAt.toISOString() } : {}),
    });
  }

  for (const n of input.news) {
    push({
      kind: 'news',
      at: n.ts.toISOString(),
      candle: candleOf(n.ts),
      title: `News (${n.impact.toLowerCase()} impact, ${
        n.sentiment >= 0 ? 'positive' : 'negative'
      } ${fmt(n.sentiment)}): ${n.category.toLowerCase().replace(/_/g, ' ')}`,
      details: [n.summary],
      tone: n.impact === 'HIGH' ? 'warn' : 'neutral',
      marker: 'news',
    });
  }

  events.sort((a, b) => a.at.localeCompare(b.at));
  const funnel = funnelOf(input);
  let stoppedAt: string | undefined;
  if (funnel.evaluated > 0) {
    for (const [key, label] of FUNNEL_STAGES) {
      if (funnel[key] === 0) {
        stoppedAt = label;
        break;
      }
    }
  }

  const dayStart = new Date(`${input.date}T09:15:00+05:30`);
  return {
    symbol: input.symbol,
    date: input.date,
    funnel,
    ...(stoppedAt ? { stoppedAt } : {}),
    events,
    overlays: {
      ...(input.openingRange
        ? {
            openingRange: {
              ...input.openingRange,
              from: dayStart.toISOString(),
              to: new Date(dayStart.getTime() + 15 * 60_000).toISOString(),
            },
          }
        : {}),
      positions: positionLines,
    },
  };
}
