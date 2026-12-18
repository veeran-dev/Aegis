import { rules, type RulesConfig } from '../config/rules';
import type { Regime } from '../types/core';
import type { IndicatorSnapshot } from '../types/indicators';
import type { LevelsSnapshot } from '../types/levels';
import type {
  Bias,
  RuleEvaluation,
  RuleLayer,
  RuleResult,
  SetupName,
  Signal,
} from '../types/signal';
import type { Allowed, StockContext } from './context';
import { evaluateGates, type GateInput } from './layers/gates';
import {
  allowedDirections,
  intersectBias,
  regimeResult,
} from './layers/regime';
import { runFilters } from './layers/filters';
import { computeStop } from './layers/stop';
import { computeTargets } from './layers/targets';
import { failedRequired, rule } from './rule';
import { evaluateBreakout } from './setups/breakout';
import { directionOf } from '../shared/direction';
import { evaluateOrb } from './setups/orb';
import { evaluatePullback } from './setups/pullback';
import type { SymbolState } from './stateMachine';
import { roundToTick } from './tick';

const FIVE_MINUTES_MS = 5 * 60_000;

export interface EvaluationInput {
  symbol: string;
  machineState: SymbolState;
  /** The 5m candle that just closed. */
  snapshot: IndicatorSnapshot;
  /** Today's closed 5m snapshots, oldest first, ending with `snapshot`. */
  window: readonly IndicatorSnapshot[];
  levels: LevelsSnapshot | undefined;
  tickSize: number;
  newsScore: number;
  /** Bias from the last 15m close. */
  bias: Bias;
  /** Undefined until the first Nifty 15m candle. */
  regime: Regime | undefined;
  /** Gate inputs except the time, which comes from the candle. */
  gates: Omit<GateInput, 'now'>;
  sector: string | undefined;
  openSectors: ReadonlySet<string>;
  candlesSinceStopOut: number | undefined;
  newId: () => string;
  createdAt: Date;
}

export interface EvaluationResult {
  evaluation: RuleEvaluation;
  signal?: Signal;
  /** Ranking score: volRatio x roomToTargetR x (1 + |news|). */
  score?: number;
}

/**
 * Applies the rule set to one stock on one 5m close, in the order
 * state -> L0 gates -> L1 regime -> L2 bias -> L3 setups -> L5 stop ->
 * L6 targets -> L4 filters, and returns the `rule.evaluated` record plus the
 * signal if every layer passed.
 */
export function evaluateStock(
  input: EvaluationInput,
  config: RulesConfig = rules,
): EvaluationResult {
  const { snapshot } = input;
  const results: RuleResult[] = [];
  const setupTried: SetupName[] = [];
  // Results of setups that were tried but did not fire stay in the log but are
  // not part of the signal's own rule list.
  const discarded = new Set<RuleResult>();
  let layer: RuleLayer = 0;
  let bias: Bias = input.bias;

  const skip = (reason: string): EvaluationResult => ({
    evaluation: {
      symbol: input.symbol,
      ts: snapshot.ts,
      layer,
      ...(input.regime ? { regime: input.regime } : {}),
      bias,
      setupTried,
      results,
      outcome: 'SKIPPED',
      reason,
    },
  });

  if (snapshot.dirty) return skip('dirty snapshot, evaluation skipped');
  if (input.machineState !== 'IDLE') {
    return skip(`symbol state ${input.machineState}`);
  }
  const { levels, regime } = input;
  if (!levels) return skip('levels missing');

  // Layer 0: global gates.
  const gates = evaluateGates({ ...input.gates, now: snapshot.ts }, config);
  results.push(...gates.results);
  if (!gates.ok) {
    return skip(
      `gates failed: ${failedRequired(gates.results)
        .map((r) => r.id)
        .join(',')}`,
    );
  }

  // Layer 1: regime and allowed directions.
  layer = 1;
  if (!regime) {
    results.push(rule('R1', false, 'Nifty regime not available yet'));
    return skip('Nifty regime unavailable');
  }
  const allowed: Allowed = allowedDirections(regime, input.newsScore, config);
  results.push(regimeResult(regime, allowed));

  // Layer 2: stock bias intersected with the allowed directions.
  layer = 2;
  bias = intersectBias(input.bias, allowed);
  results.push(
    rule('BIAS', bias !== 'NONE', `bias ${input.bias} -> ${bias} after regime`),
  );
  if (bias === 'NONE')
    return skip(`bias ${input.bias} not tradable in ${regime}`);

  const side = bias === 'LONG' ? 'BUY' : 'SELL';
  const dir = directionOf(side);
  const ctx: StockContext = {
    symbol: input.symbol,
    now: snapshot.ts,
    candle: snapshot,
    window: input.window,
    levels,
    tickSize: input.tickSize,
    newsScore: input.newsScore,
    bias,
    regime,
    allowed,
  };

  // Layer 3: setups in priority order; the first that fires wins.
  layer = 3;
  const order: Array<{
    name: SetupName;
    evaluate: () => ReturnType<typeof evaluatePullback>;
  }> = [
    {
      name: 'LEVEL_BREAKOUT',
      evaluate: () =>
        evaluateBreakout(ctx, side, { lunch: gates.lunch }, config),
    },
    { name: 'ORB', evaluate: () => evaluateOrb(ctx, side, config) },
    {
      name: 'VWAP_PULLBACK',
      evaluate: () => evaluatePullback(ctx, side, config),
    },
  ];
  const permitted = order.filter(
    (setup) =>
      (!allowed.onlySetups || allowed.onlySetups.includes(setup.name)) &&
      (!gates.lunch || setup.name === 'VWAP_PULLBACK'),
  );
  let candidate;
  for (const setup of permitted) {
    setupTried.push(setup.name);
    const evaluation = setup.evaluate();
    results.push(...evaluation.results);
    if (evaluation.candidate) {
      candidate = evaluation.candidate;
      break;
    }
    evaluation.results.forEach((result) => discarded.add(result));
  }
  if (!candidate) return skip('no setup fired');

  // Layer 5: stop loss.
  layer = 5;
  const entry = roundToTick(candidate.entry, input.tickSize);
  const stop = computeStop(
    dir,
    entry,
    candidate.structureStop,
    snapshot.atr14,
    input.tickSize,
    candidate.stopBuffer === undefined ? {} : { buffer: candidate.stopBuffer },
    config,
  );
  results.push(...stop.results);
  if (!stop.ok)
    return skip(
      `stop rejected: ${failedRequired(stop.results)
        .map((r) => r.id)
        .join(',')}`,
    );

  // Layer 6: targets.
  layer = 6;
  const targets = computeTargets(
    dir,
    entry,
    stop.risk,
    levels.zones,
    snapshot.atr14,
    input.tickSize,
    config,
  );
  results.push(...targets.results);

  // Layer 4: confirmation filters.
  layer = 4;
  const filters = runFilters(
    {
      ctx,
      dir,
      entry,
      risk: stop.risk,
      sector: input.sector,
      openSectors: input.openSectors,
      candlesSinceStopOut: input.candlesSinceStopOut,
    },
    config,
  );
  results.push(...filters);
  if (failedRequired(filters).length > 0) {
    return skip(
      `filters failed: ${failedRequired(filters)
        .map((r) => r.id)
        .join(',')}`,
    );
  }

  const signal: Signal = {
    id: input.newId(),
    symbol: input.symbol,
    side,
    setup: candidate.setup,
    entryType: candidate.entryType,
    entry,
    stopLoss: stop.stop,
    riskPerShare: stop.risk,
    t1: targets.t1,
    t2: targets.t2,
    sizeMultiplier: allowed.sizeMultiplier,
    validUntil: new Date(
      snapshot.ts.getTime() + candidate.validCandles * FIVE_MINUTES_MS,
    ),
    newsScore: input.newsScore,
    regime,
    rules: results.filter((result) => !discarded.has(result)),
    rulesVersion: config.version,
    createdAt: input.createdAt,
  };
  const roomR = dir.distance(targets.t2, entry) / stop.risk;
  return {
    evaluation: {
      symbol: input.symbol,
      ts: snapshot.ts,
      layer,
      regime,
      bias,
      setupTried,
      results,
      outcome: 'SIGNAL',
    },
    signal,
    score: snapshot.volRatio * roomR * (1 + Math.abs(input.newsScore)),
  };
}
