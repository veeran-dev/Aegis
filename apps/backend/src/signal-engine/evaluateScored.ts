import { istDate } from '../clock/ist';
import { riskConfig } from '../config/risk';
import type { RulesConfig } from '../config/rules';
import { ratesFor } from '../shared/charges';
import { directionOf } from '../shared/direction';
import { costToRiskOf, type CostToRiskInput } from '../shared/tradeCost';
import type { Side } from '../types/core';
import type { RuleLayer, RuleResult, SetupName, Signal } from '../types/signal';
import type {
  Allowed,
  SetupCandidate,
  SetupEvaluation,
  StockContext,
} from './context';
import type { EvaluationInput, EvaluationResult } from './evaluate';
import { runFilters } from './layers/filters';
import { evaluateGates } from './layers/gates';
import { allowedDirections, regimeResult } from './layers/regime';
import { computeStop } from './layers/stop';
import {
  computeBigStop,
  computeLevelTarget,
  setupView,
  timeEntry,
} from './layers/biggerMove';
import { computeTargets } from './layers/targets';
import { failedRequired, fmt, rule } from './rule';
import { scorePenalties, soften } from './scoring';
import { evaluateBreakout } from './setups/breakout';
import { evaluateOrb } from './setups/orb';
import { evaluatePullback } from './setups/pullback';
import { roundToTick } from './tick';
import { volumeRatio } from './volumeRatio';

const FIVE_MINUTES_MS = 5 * 60_000;

/** A setup that fired, taken through stop, targets, filters and the score. */
interface Assessed {
  layer: RuleLayer;
  penalty: number;
  /** Why it was refused; undefined when it may trade. */
  reason?: string;
  signal?: Signal;
  /** The risk limits on stop, reward and charges would accept it. */
  feasible?: boolean;
  rank?: number;
}

const ids = (results: readonly RuleResult[]) =>
  failedRequired(results)
    .map((r) => r.id)
    .join(',');

/**
 * Whether the stop, reward and charges of a candidate fit the risk limits.
 * Only orders the candidates; the risk manager alone approves.
 */
function coversItsCosts(
  trade: Omit<CostToRiskInput, 'quantity'>,
  sizeMultiplier: number,
  at: Date,
): boolean {
  const { entry, riskPerShare, t2 } = trade;
  const quantity = Math.floor(
    Math.min(
      (riskConfig.capital * riskConfig.maxPositionValuePct * sizeMultiplier) /
        entry,
      (riskConfig.capital * riskConfig.riskPerTradePct * sizeMultiplier) /
        riskPerShare,
    ),
  );
  const cost = costToRiskOf({ ...trade, quantity }, ratesFor(istDate(at)));
  return (
    cost !== undefined &&
    cost.ratio <= riskConfig.maxCostToRiskR &&
    riskPerShare / entry >= riskConfig.minStopDistancePct &&
    riskPerShare / entry <= riskConfig.maxStopDistancePct &&
    Math.abs(t2 - entry) / riskPerShare >= riskConfig.minRewardRisk - 1e-9
  );
}

/**
 * The rule set with penalty scoring on (config `scoring.mode: 'ON'`).
 *
 * Same layers as `evaluateStock`, with three differences:
 * - the confirmations in SCORED_RULES cost points instead of blocking;
 * - a sideways Nifty and a stock without a direction are penalties, so every
 *   setup and both allowed sides are tried. A trade against the Nifty trend or
 *   against the stock's own direction is still never taken;
 * - every setup that fires is assessed, and the one with the fewest penalty
 *   points trades: full size when clean, reduced size when borderline.
 */
export function evaluateScored(
  input: EvaluationInput,
  config: RulesConfig,
): EvaluationResult {
  const { snapshot, levels, regime } = input;
  const results: RuleResult[] = [];
  const setupTried: SetupName[] = [];

  const skip = (layer: RuleLayer, reason: string): EvaluationResult => ({
    evaluation: {
      symbol: input.symbol,
      ts: snapshot.ts,
      layer,
      ...(regime ? { regime } : {}),
      bias: input.bias,
      setupTried,
      results,
      outcome: 'SKIPPED',
      reason,
    },
  });

  if (snapshot.dirty) return skip(0, 'dirty snapshot, evaluation skipped');
  if (input.machineState !== 'IDLE') {
    return skip(0, `symbol state ${input.machineState}`);
  }
  if (!levels) return skip(0, 'levels missing');

  const gates = evaluateGates({ ...input.gates, now: snapshot.ts }, config);
  results.push(...gates.results);
  if (!gates.ok) return skip(0, `gates failed: ${ids(gates.results)}`);

  if (!regime) {
    results.push(rule('R1', false, 'Nifty regime not available yet'));
    return skip(1, 'Nifty regime unavailable');
  }
  // Sideways is a penalty here, so it does not limit which setups may run.
  const allowed: Allowed = allowedDirections(regime, input.newsScore, {
    ...config,
    regime: { ...config.regime, sidewaysSetups: 'ALL' },
  });
  results.push(regimeResult(regime, allowed));

  const sides = (['BUY', 'SELL'] as const).filter(
    (side) =>
      (side === 'BUY' ? allowed.long : allowed.short) &&
      (input.bias === 'NONE' || input.bias === directionOf(side).bias),
  );
  results.push(
    rule(
      'BIAS',
      sides.length > 0,
      `bias ${input.bias}; sides to check: ${sides.join(', ') || 'none'}`,
    ),
  );
  if (sides.length === 0) {
    return skip(2, `bias ${input.bias} not tradable in ${regime}`);
  }

  const view = setupView(snapshot, input.window, input.longerWindow, config);
  if (!view) return skip(2, 'no usable 15m candle');
  const ctx: StockContext = {
    symbol: input.symbol,
    now: view.candle.ts,
    candle: view.candle,
    window: view.window,
    levels,
    tickSize: input.tickSize,
    newsScore: input.newsScore,
    bias: input.bias,
    regime,
    allowed,
  };
  const setups: Array<[SetupName, (side: Side) => SetupEvaluation]> = [
    [
      'LEVEL_BREAKOUT',
      (side) => evaluateBreakout(ctx, side, { lunch: gates.lunch }, config),
    ],
    ['ORB', (side) => evaluateOrb(ctx, side, config)],
    ['VWAP_PULLBACK', (side) => evaluatePullback(ctx, side, config)],
  ];

  const big = config.biggerMoves.enabled;
  const assess = (
    found: SetupCandidate,
    setupResults: readonly RuleResult[],
  ): Assessed => {
    const { side } = found;
    const dir = directionOf(side);
    const own: RuleResult[] = soften(
      [
        rule(
          'REGIME_FIT',
          regime === (side === 'BUY' ? 'TREND_UP' : 'TREND_DOWN'),
          `Nifty ${regime} for a ${side}`,
        ),
      ],
      config,
    );
    const finish = (
      layer: RuleLayer,
      reason: string | undefined,
      extra: Partial<Assessed> = {},
    ): Assessed => {
      const score = scorePenalties([...setupResults, ...own], config);
      const size = Math.min(allowed.sizeMultiplier, score.sizeMultiplier);
      const verdict = reason
        ? `not traded: ${reason}`
        : score.passed
        ? `trade at size x${fmt(size)}`
        : 'skip';
      own.push({
        ...rule(
          'SCORE',
          score.passed,
          `${found.setup} ${side}: ${fmt(score.total)} points (skip at ${
            config.scoring.skipAt
          }): ${score.breakdown}; ${verdict}`,
        ),
        penalty: score.total,
      });
      results.push(...own);
      return {
        layer,
        penalty: score.total,
        ...(reason
          ? { reason }
          : score.passed
          ? {}
          : { reason: 'too many warning signs' }),
        ...extra,
      };
    };

    let candidate = found;
    if (big) {
      const timed = timeEntry(
        dir,
        found,
        view.candle,
        snapshot,
        input.tickSize,
        config,
      );
      own.push(timed.result);
      if (!timed.result.passed) {
        return finish(3, 'waiting for the 5m entry candle');
      }
      candidate = timed.candidate;
    }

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
    own.push(...stop.results);
    if (!stop.ok) return finish(5, `stop rejected: ${ids(stop.results)}`);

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
    own.push(...targets.results);
    if (failedRequired(targets.results).length > 0) {
      return finish(6, `target rejected: ${ids(targets.results)}`);
    }

    const filters = soften(
      runFilters(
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
      ),
      config,
    );
    own.push(...filters);
    if (failedRequired(filters).length > 0) {
      return finish(4, `filters failed: ${ids(filters)}`);
    }

    const outcome = finish(4, undefined);
    if (outcome.reason) return outcome;
    const score = scorePenalties([...setupResults, ...own], config);
    const roomR = dir.distance(targets.t2, entry) / stop.risk;
    const sizeMultiplier = Math.min(
      allowed.sizeMultiplier,
      score.sizeMultiplier,
    );
    return {
      ...outcome,
      feasible: coversItsCosts(
        {
          side,
          entry,
          stopLoss: stop.stop,
          t2: targets.t2,
          riskPerShare: stop.risk,
        },
        sizeMultiplier,
        snapshot.ts,
      ),
      // Cleaner candidates rank first among otherwise equal ones.
      rank:
        volumeRatio(view.candle, config).value *
        roomR *
        (1 + Math.abs(input.newsScore)) *
        (1 - Math.min(outcome.penalty, 100) / 100),
      signal: {
        id: '',
        symbol: input.symbol,
        side,
        setup: candidate.setup,
        entryType: candidate.entryType,
        entry,
        stopLoss: stop.stop,
        riskPerShare: stop.risk,
        t1: targets.t1,
        t2: targets.t2,
        // Never larger than the regime or news exception allows.
        sizeMultiplier,
        validUntil: new Date(
          snapshot.ts.getTime() + candidate.validCandles * FIVE_MINUTES_MS,
        ),
        newsScore: input.newsScore,
        regime,
        rules: [...gates.results, ...results.slice(shared, shared + 2)]
          .concat(setupResults)
          .concat(own),
        rulesVersion: `${config.version}+scoring`,
        createdAt: input.createdAt,
      },
    };
  };
  // R1 and BIAS sit right after the gates.
  const shared = gates.results.length;

  const assessed: Assessed[] = [];
  for (const [name, evaluate] of setups) {
    if (gates.lunch && name !== 'VWAP_PULLBACK') continue;
    setupTried.push(name);
    for (const side of sides) {
      const evaluation = evaluate(side);
      results.push(...evaluation.results);
      if (evaluation.candidate) {
        assessed.push(assess(evaluation.candidate, evaluation.results));
      }
    }
  }
  if (assessed.length === 0) return skip(3, 'no setup fired');

  // Fewest penalty points first; ties keep the setup priority order. A setup
  // the risk manager is certain to reject on cost never beats one it may
  // accept; alone, it still goes there so the rejection is recorded.
  const byPenalty = [...assessed].sort((a, b) => a.penalty - b.penalty);
  const tradable = byPenalty.filter((a) => a.signal !== undefined);
  const best = tradable.find((a) => a.feasible) ?? tradable[0];
  if (!best?.signal) {
    return skip(byPenalty[0].layer, byPenalty[0].reason ?? 'not tradable');
  }
  return {
    evaluation: {
      symbol: input.symbol,
      ts: snapshot.ts,
      layer: 4,
      regime,
      bias: input.bias,
      setupTried,
      results,
      outcome: 'SIGNAL',
    },
    signal: { ...best.signal, id: input.newId() },
    score: best.rank ?? 0,
  };
}

/**
 * Shadow mode: what scoring would have decided for this check, as one
 * informational row. Undefined when no setup fired. Never affects a decision.
 */
export function shadowScore(
  input: EvaluationInput,
  config: RulesConfig,
): RuleResult | undefined {
  const { evaluation, signal } = evaluateScored(
    { ...input, newId: () => 'shadow' },
    { ...config, scoring: { ...config.scoring, mode: 'ON' } },
  );
  const rows = (signal?.rules ?? evaluation.results).filter(
    (r) => r.id === 'SCORE',
  );
  if (rows.length === 0) return undefined;
  const best = rows.reduce((a, b) =>
    (b.penalty ?? 0) < (a.penalty ?? 0) ? b : a,
  );
  return {
    ...best,
    id: 'SCORE_SHADOW',
    passed: signal !== undefined,
    required: false,
  };
}
