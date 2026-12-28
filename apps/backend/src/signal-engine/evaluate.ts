import { istMinutesOfDay, parseHhmm } from '../clock/ist';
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
import { evaluateScored, shadowScore } from './evaluateScored';
import { runFilters } from './layers/filters';
import { computeStop } from './layers/stop';
import {
  computeBigStop,
  computeLevelTarget,
  setupView,
  timeEntry,
} from './layers/biggerMove';
import { computeTargets } from './layers/targets';
import { failedRequired, rule } from './rule';
import { evaluateBreakout } from './setups/breakout';
import { directionOf } from '../shared/direction';
import { evaluateOrb } from './setups/orb';
import { evaluatePullback } from './setups/pullback';
import type { SymbolState } from './stateMachine';
import { roundToTick } from './tick';
import { volumeRatio } from './volumeRatio';

const FIVE_MINUTES_MS = 5 * 60_000;

export interface EvaluationInput {
  symbol: string;
  machineState: SymbolState;
  /** The 5m candle that just closed. */
  snapshot: IndicatorSnapshot;
  /** Today's closed 5m snapshots, oldest first, ending with `snapshot`. */
  window: readonly IndicatorSnapshot[];
  /** Today's closed 15m snapshots, oldest first; only for `biggerMoves`. */
  longerWindow?: readonly IndicatorSnapshot[];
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
  /** Ranking score: volume ratio (per rules.volume.basis) x roomToTargetR x (1 + |news|). */
  score?: number;
}

/**
 * Applies the rule set to one stock on one 5m close, in the order
 * state -> L0 gates -> L1 regime -> L2 bias -> L3 setups -> L5 stop ->
 * L6 targets -> L4 filters, and returns the `rule.evaluated` record plus the
 * signal if every layer passed.
 *
 * `scoring.mode` picks the variant: 'ON' uses the penalty-scored rule set;
 * 'SHADOW' decides with the rules below and only records the score.
 */
export function evaluateStock(
  input: EvaluationInput,
  config: RulesConfig = rules,
): EvaluationResult {
  if (config.scoring.mode === 'ON') return evaluateScored(input, config);
  const result = evaluateStrict(input, config);
  if (config.scoring.mode === 'OFF') return result;
  const shadow = shadowScore(input, config);
  if (!shadow) return result;
  return {
    ...result,
    evaluation: {
      ...result.evaluation,
      results: [...result.evaluation.results, shadow],
    },
    ...(result.signal
      ? {
          signal: {
            ...result.signal,
            rules: [...result.signal.rules, shadow],
          },
        }
      : {}),
  };
}

/** Every required rule must pass (the live rules). */
function evaluateStrict(
  input: EvaluationInput,
  config: RulesConfig,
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
  // ORB-lite (orb.requireBias false): without a usable direction, ORB alone may
  // still trade the side the price broke out of the opening range.
  const orbLiteSide =
    bias === 'NONE'
      ? orbLiteSideOf(input, snapshot, levels, allowed, gates.lunch, config)
      : undefined;
  results.push(
    rule(
      'BIAS',
      bias !== 'NONE' || orbLiteSide !== undefined,
      orbLiteSide
        ? `bias ${input.bias} -> ${bias} after regime; ORB-lite: ${orbLiteSide} from the opening-range break`
        : `bias ${input.bias} -> ${bias} after regime`,
    ),
  );
  if (bias === 'NONE' && !orbLiteSide)
    return skip(`bias ${input.bias} not tradable in ${regime}`);
  if (orbLiteSide) bias = orbLiteSide === 'BUY' ? 'LONG' : 'SHORT';

  const side = orbLiteSide ?? (bias === 'LONG' ? 'BUY' : 'SELL');
  const dir = directionOf(side);
  const view = setupView(snapshot, input.window, input.longerWindow, config);
  if (!view) return skip('no usable 15m candle');
  const ctx: StockContext = {
    symbol: input.symbol,
    now: view.candle.ts,
    candle: view.candle,
    window: view.window,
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
      (!gates.lunch || setup.name === 'VWAP_PULLBACK') &&
      // A direction taken from the breakout only qualifies the ORB.
      (!orbLiteSide || setup.name === 'ORB'),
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
  const big = config.biggerMoves.enabled;
  if (big) {
    const timed = timeEntry(
      dir,
      candidate,
      view.candle,
      snapshot,
      input.tickSize,
      config,
    );
    results.push(timed.result);
    if (!timed.result.passed) return skip('waiting for the 5m entry candle');
    candidate = timed.candidate;
  }

  // Layer 5: stop loss.
  layer = 5;
  const entry = roundToTick(candidate.entry, input.tickSize);
  const stop = big
    ? computeBigStop(
        dir,
        entry,
        candidate.structureStop,
        view.window,
        input.window,
        snapshot.ts,
        input.tickSize,
        config,
      )
    : computeStop(
        dir,
        entry,
        candidate.structureStop,
        snapshot.atr14,
        input.tickSize,
        candidate.stopBuffer === undefined
          ? {}
          : { buffer: candidate.stopBuffer },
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
  const targets = big
    ? computeLevelTarget(
        dir,
        entry,
        stop,
        levels,
        input.window,
        snapshot.ts,
        input.tickSize,
        config,
      )
    : computeTargets(
        dir,
        entry,
        stop.risk,
        levels.zones,
        snapshot.atr14,
        input.tickSize,
        config,
      );
  results.push(...targets.results);
  if (failedRequired(targets.results).length > 0) {
    return skip(
      `target rejected: ${failedRequired(targets.results)
        .map((r) => r.id)
        .join(',')}`,
    );
  }

  // Layer 4: confirmation filters.
  layer = 4;
  const filters = runFilters(
    {
      ctx,
      dir,
      entry,
      risk: stop.risk,
      t2: targets.t2,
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
    score:
      volumeRatio(view.candle, config).value *
      roomR *
      (1 + Math.abs(input.newsScore)),
  };
}

/**
 * ORB-lite side: the side the candle closed beyond the opening range, when
 * ORB-lite is on, ORB may run now (window, regime's setups, not lunch), the
 * regime allows that side, and the stock's own direction does not point the
 * other way. Otherwise undefined.
 */
function orbLiteSideOf(
  input: EvaluationInput,
  snapshot: IndicatorSnapshot,
  levels: LevelsSnapshot,
  allowed: Allowed,
  lunch: boolean,
  config: RulesConfig,
): 'BUY' | 'SELL' | undefined {
  if (config.orb.requireBias || lunch) return undefined;
  if (allowed.onlySetups && !allowed.onlySetups.includes('ORB'))
    return undefined;
  const minutes = istMinutesOfDay(snapshot.ts);
  if (
    minutes < parseHhmm(config.time.orbStart) ||
    minutes > parseHhmm(config.time.orbEnd)
  ) {
    return undefined;
  }
  const { orh, orl } = levels;
  if (orh === undefined || orl === undefined) return undefined;
  const side =
    snapshot.close > orh ? 'BUY' : snapshot.close < orl ? 'SELL' : undefined;
  if (!side) return undefined;
  if (side === 'BUY' ? !allowed.long : !allowed.short) return undefined;
  if (
    input.bias !== 'NONE' &&
    input.bias !== (side === 'BUY' ? 'LONG' : 'SHORT')
  ) {
    return undefined;
  }
  return side;
}
