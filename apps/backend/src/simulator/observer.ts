import type { AnyEnvelope } from '../bus/envelope';
import { formatIst } from '../clock/ist';
import type { Order, Position } from '../types/order';
import type { RiskDecision } from '../types/risk';
import type { RuleEvaluation, RuleResult, Signal } from '../types/signal';
import { LAST_RULE, setupOf, WINDOW_RULES } from '../signal-engine/ruleGroups';

/** Stages from candle to closed trade; the first one that stays 0 is where trades die. */
export const FUNNEL_STAGES = [
  'candles5m',
  'evaluated',
  'passedGates',
  'regimeOk',
  'biasOk',
  'setupFired',
  'filtersOk',
  'signals',
  'riskApproved',
  'entryOrders',
  'filled',
  'closed',
] as const;
export type FunnelStage = (typeof FUNNEL_STAGES)[number];
export type Funnel = Record<FunnelStage, number>;

export interface NearMiss {
  time: string;
  symbol: string;
  /** Setup name, or FILTERS for a signal blocked by exactly one filter. */
  stage: string;
  ruleId: string;
  detail: string;
}

export interface DecisionRow {
  time: string;
  symbol: string;
  outcome: RuleEvaluation['outcome'];
  layer: number;
  regime: string;
  bias: string;
  reason: string;
  failed: string[];
}

/** A recorded stock the scanner's filters refused, so it could not trade. */
export interface FilteredStock {
  symbol: string;
  reason: string;
}

export interface SimReport {
  funnel: Funnel;
  /** Stocks left out for the whole day by the scanner's filters. */
  filtered: FilteredStock[];
  /** Skip reason -> count, e.g. "L3 no setup fired". */
  skipReasons: Record<string, number>;
  /** Required rule ID -> times it failed, by setup (and FILTERS). */
  blockers: Record<string, Record<string, number>>;
  nearMisses: NearMiss[];
  decisions: DecisionRow[];
  signals: Signal[];
  riskDecisions: Array<RiskDecision & { symbol: string }>;
  orders: Order[];
  positions: Position[];
  realizedPnl: number;
}

const hhmm = (date: Date): string => formatIst(date).slice(11, 16);

/**
 * Watches every bus event of a simulation and builds the report: the funnel,
 * which rules block most, the evaluations that missed by exactly one rule,
 * and the signal/risk/order/position tables. Pure bookkeeping, no I/O.
 */
export class SimObserver {
  private readonly funnel: Funnel = Object.fromEntries(
    FUNNEL_STAGES.map((stage) => [stage, 0]),
  ) as Funnel;
  private readonly skipReasons: Record<string, number> = {};
  private readonly blockers: Record<string, Record<string, number>> = {};
  private readonly nearMisses: NearMiss[] = [];
  private readonly decisions: DecisionRow[] = [];
  private readonly signals: Signal[] = [];
  private readonly riskDecisions: Array<RiskDecision & { symbol: string }> = [];
  private readonly orders = new Map<string, Order>();
  private readonly positions = new Map<string, Position>();
  private filtered: FilteredStock[] = [];
  private readonly entrySeen = new Set<string>();

  constructor(
    private readonly stocks: ReadonlySet<string>,
    private readonly maxNearMisses: number,
  ) {}

  observe(envelope: AnyEnvelope): void {
    switch (envelope.type) {
      case 'watchlist.selected':
        // The last scan of the day (after the pre-open) is the one that counts.
        this.filtered = envelope.payload.candidates.flatMap((c) =>
          c.excludedReason
            ? [{ symbol: c.symbol, reason: c.excludedReason }]
            : [],
        );
        return;
      case 'candle.closed':
        if (
          envelope.payload.timeframe === '5m' &&
          this.stocks.has(envelope.payload.symbol)
        ) {
          this.funnel.candles5m += 1;
        }
        return;
      case 'rule.evaluated':
        this.onEvaluation(envelope.payload);
        return;
      case 'signal.created':
        this.funnel.signals += 1;
        this.signals.push(envelope.payload);
        return;
      case 'risk.approved':
      case 'risk.rejected':
        if (envelope.payload.decision.approved) this.funnel.riskApproved += 1;
        this.riskDecisions.push({
          ...envelope.payload.decision,
          symbol: envelope.payload.signal.symbol,
        });
        return;
      case 'order.updated': {
        const order = envelope.payload;
        this.orders.set(order.id, order);
        if (order.kind === 'ENTRY' && !this.entrySeen.has(order.signalId)) {
          this.entrySeen.add(order.signalId);
          this.funnel.entryOrders += 1;
        }
        return;
      }
      case 'position.opened':
        this.funnel.filled += 1;
        this.positions.set(envelope.payload.id, envelope.payload);
        return;
      case 'position.updated':
        this.positions.set(envelope.payload.id, envelope.payload);
        return;
      case 'position.closed':
        this.funnel.closed += 1;
        this.positions.set(envelope.payload.id, envelope.payload);
        return;
      default:
        return;
    }
  }

  private onEvaluation(e: RuleEvaluation): void {
    this.funnel.evaluated += 1;
    const signal = e.outcome === 'SIGNAL';
    // Layers: 0 state/gates, 1 regime, 2 bias, 3 setups, 4-6 filters/stop/targets.
    if (signal || e.layer >= 1) this.funnel.passedGates += 1;
    if (signal || e.layer >= 2) this.funnel.regimeOk += 1;
    if (signal || e.layer >= 3) this.funnel.biasOk += 1;
    if (signal || e.layer >= 4) this.funnel.setupFired += 1;
    if (signal) this.funnel.filtersOk += 1;

    const time = hhmm(e.ts);
    const failedRequired = e.results.filter((r) => r.required && !r.passed);
    if (!signal) {
      const key = `L${e.layer} ${e.reason ?? 'no reason'}`;
      this.skipReasons[key] = (this.skipReasons[key] ?? 0) + 1;
    }
    this.decisions.push({
      time,
      symbol: e.symbol,
      outcome: e.outcome,
      layer: e.layer,
      regime: e.regime ?? 'UNKNOWN',
      bias: e.bias,
      reason: e.reason ?? '',
      failed: failedRequired.map((r) => `${r.id}: ${r.detail}`),
    });

    // Group the failures by setup (and filters) for blockers and near misses.
    const bySetup = new Map<string, RuleResult[]>();
    const windowClosed = new Set<string>();
    for (const r of e.results) {
      const setup = setupOf(r.id);
      if (!setup || !r.required) continue;
      if (WINDOW_RULES.has(r.id)) {
        if (!r.passed) windowClosed.add(setup);
        continue;
      }
      if (!r.passed) bySetup.set(setup, [...(bySetup.get(setup) ?? []), r]);
    }
    const evaluated = new Set(e.results.map((r) => r.id));
    for (const [setup, failed] of bySetup) {
      if (windowClosed.has(setup)) continue;
      const counts = (this.blockers[setup] ??= {});
      for (const r of failed) counts[r.id] = (counts[r.id] ?? 0) + 1;
      const last = LAST_RULE[setup];
      const fullyChecked = last === undefined || evaluated.has(last);
      if (
        fullyChecked &&
        failed.length === 1 &&
        this.nearMisses.length < this.maxNearMisses
      ) {
        this.nearMisses.push({
          time,
          symbol: e.symbol,
          stage: setup,
          ruleId: failed[0].id,
          detail: failed[0].detail,
        });
      }
    }
  }

  report(): SimReport {
    const positions = [...this.positions.values()];
    return {
      funnel: { ...this.funnel },
      filtered: [...this.filtered],
      skipReasons: { ...this.skipReasons },
      blockers: JSON.parse(JSON.stringify(this.blockers)) as Record<
        string,
        Record<string, number>
      >,
      nearMisses: [...this.nearMisses],
      decisions: [...this.decisions],
      signals: [...this.signals],
      riskDecisions: [...this.riskDecisions],
      orders: [...this.orders.values()],
      positions,
      realizedPnl: positions.reduce((sum, p) => sum + p.realizedPnl, 0),
    };
  }
}

/** The first funnel stage that is 0 after a non-zero one: where trades stop. */
export function funnelBreak(funnel: Funnel): FunnelStage | undefined {
  for (let i = 1; i < FUNNEL_STAGES.length; i += 1) {
    if (funnel[FUNNEL_STAGES[i]] === 0 && funnel[FUNNEL_STAGES[i - 1]] > 0) {
      return FUNNEL_STAGES[i];
    }
  }
  return undefined;
}
