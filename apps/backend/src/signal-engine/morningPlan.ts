import { istMinutesOfDay, parseHhmm } from '../clock/ist';
import { rules, type RulesConfig } from '../config/rules';
import { directionOf } from '../shared/direction';
import { planDistances } from '../shared/planDistances';
import type { Side } from '../types/core';
import type { IndicatorSnapshot } from '../types/indicators';
import type { LevelsSnapshot } from '../types/levels';
import type { PlannedSide, PlanRank, StockPlan } from '../types/plan';
import type { RuleResult, Signal } from '../types/signal';
import type { EvaluationInput, EvaluationResult } from './evaluate';
import { evaluateGates } from './layers/gates';
import { failedRequired, fmt, rule } from './rule';
import { roundToTick } from './tick';
import { volumeRatio } from './volumeRatio';

/** Absorbs floating-point noise on a value of exactly the limit. */
const EPSILON = 1e-9;
const MINUTE_MS = 60_000;
const CANDLE_MINUTES = 5;
const SESSION_OPEN = '09:15';
const SIDES: readonly Side[] = ['BUY', 'SELL'];

const minutesSinceOpen = (ts: Date): number =>
  istMinutesOfDay(ts) - parseHhmm(SESSION_OPEN);

/** Highest and lowest price of the first minutes of the session. */
export interface OpeningRange {
  high: number;
  low: number;
}

/**
 * The range of the first `morningPlan.rangeMinutes`. Undefined while it is
 * still forming or when one of its candles is missing.
 */
export function openingRange(
  window: readonly IndicatorSnapshot[],
  config: RulesConfig = rules,
): OpeningRange | undefined {
  const { rangeMinutes } = config.morningPlan;
  const first = window.filter((c) => minutesSinceOpen(c.ts) <= rangeMinutes);
  if (first.length < rangeMinutes / CANDLE_MINUTES) return undefined;
  return {
    high: Math.max(...first.map((c) => c.high)),
    low: Math.min(...first.map((c) => c.low)),
  };
}

/**
 * A stock's plan for the day. Before the open the levels are yesterday's high
 * and low; once the opening range is known, a level inside it moves to the
 * range's edge, so that only a new break can trigger. Pure.
 */
export function planStock(
  levels: LevelsSnapshot,
  range: OpeningRange | undefined,
  tick: number,
  config: RulesConfig = rules,
): StockPlan {
  const { symbol } = levels;
  const found = planDistances(
    levels.pdc,
    levels.atrDaily,
    levels.tradeDate,
    config,
  );
  if ('reason' in found) return { symbol, sides: [], reason: found.reason };
  return {
    symbol,
    sides: SIDES.map((side): PlannedSide => {
      const dir = directionOf(side);
      const yesterday = side === 'BUY' ? levels.pdh : levels.pdl;
      const early = side === 'BUY' ? range?.high : range?.low;
      const moved = early !== undefined && dir.beyond(early, yesterday);
      const level = moved ? early : yesterday;
      const edge = side === 'BUY' ? 'high' : 'low';
      return {
        side,
        level,
        source: moved
          ? `first ${config.morningPlan.rangeMinutes} minutes' ${edge}`
          : `yesterday's ${edge}`,
        stop: roundToTick(dir.back(level, found.stop), tick),
        target: roundToTick(dir.shift(level, found.target), tick),
      };
    }),
  };
}

export interface MorningPlanInput extends EvaluationInput {
  /** Today's closed 5m snapshots of the index, oldest first. */
  indexWindow: readonly IndicatorSnapshot[];
  indexPreviousClose: number | undefined;
  /** This stock already had a trade today. */
  taken: boolean;
  /** The stock's place in today's table; undefined with `planRank` off. */
  rank?: PlanRank;
}

/**
 * Checks one stock of the morning plan on a closed 5m candle. A signal needs a
 * fresh break of the planned level, confirmed by the candle, its volume and
 * the Nifty. The stop and target keep their planned distances from the entry.
 * `score` decides which break of the same candle goes first.
 */
export function evaluateMorningPlan(
  input: MorningPlanInput,
  config: RulesConfig = rules,
): EvaluationResult {
  const { snapshot, levels, regime, window } = input;
  const p = config.morningPlan;
  const results: RuleResult[] = [];
  const skip = (layer: 0 | 3 | 4, reason: string): EvaluationResult => ({
    evaluation: {
      symbol: input.symbol,
      ts: snapshot.ts,
      layer,
      ...(regime ? { regime } : {}),
      bias: input.bias,
      setupTried: ['MORNING_PLAN'],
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
  if (!regime) return skip(0, 'Nifty regime unavailable');
  if (input.taken) return skip(0, 'plan: this stock already traded today');

  const gates = evaluateGates({ ...input.gates, now: snapshot.ts }, config);
  results.push(...gates.results);
  if (!gates.ok) {
    return skip(
      0,
      `gates failed: ${failedRequired(gates.results)
        .map((r) => r.id)
        .join(',')}`,
    );
  }
  const minutes = minutesSinceOpen(snapshot.ts);
  if (minutes <= p.rangeMinutes) return skip(3, 'plan: opening range forming');
  if (istMinutesOfDay(snapshot.ts) > parseHhmm(p.until)) {
    return skip(3, `plan: no entries after ${p.until}`);
  }
  const range = openingRange(window, config);
  if (!range || window.length * CANDLE_MINUTES !== minutes) {
    return skip(3, 'plan: candles missing since the open');
  }

  const plan = planStock(levels, range, input.tickSize, config);
  if (plan.reason) return skip(3, 'plan: stock not planned today');
  const { rank } = input;
  if (rank?.verdict === 'REJECTED') {
    return skip(3, 'plan: planned profit does not pay for the trade');
  }
  const previous = window[window.length - 2];
  const found = plan.sides.find((s) => {
    const dir = directionOf(s.side);
    return (
      dir.beyond(snapshot.close, s.level) &&
      !dir.beyond(previous.close, s.level)
    );
  });
  if (!found) return skip(3, 'plan: no planned level broken');

  const { side, level } = found;
  const dir = directionOf(side);
  const distance = Math.abs(level - found.stop);
  const target = Math.abs(found.target - level);
  const volume = volumeRatio(snapshot, {
    ...config,
    volume: { ...config.volume, basis: 'TIME_OF_DAY' },
  });
  const index = input.indexWindow[input.indexWindow.length - 1];
  const indexOpen = input.indexWindow[0]?.open;
  const pdc = input.indexPreviousClose;
  const chase = dir.distance(snapshot.close, level) / distance;
  results.push(
    rule(
      'MP_LEVEL',
      true,
      `${side} level ${fmt(level)} (${found.source}) broken: closed at ${fmt(
        snapshot.close,
      )}, the candle before at ${fmt(previous.close)}`,
    ),
    rule(
      'MP_CANDLE',
      dir.beyond(snapshot.close, snapshot.open),
      `candle ${fmt(snapshot.open)} to ${fmt(snapshot.close)}`,
    ),
    rule(
      'MP_VOLUME',
      volume.value >= p.minVolRatio,
      `volume ${fmt(volume.value)} >= ${p.minVolRatio} [${volume.detail}]`,
    ),
    rule(
      'MP_NIFTY',
      index?.ts.getTime() === snapshot.ts.getTime() &&
        indexOpen !== undefined &&
        pdc !== undefined &&
        dir.beyond(index.close, pdc) &&
        dir.beyond(index.close, indexOpen),
      `Nifty ${fmt(index?.close ?? Number.NaN)}, previous close ${fmt(
        pdc ?? Number.NaN,
      )}, open ${fmt(indexOpen ?? Number.NaN)}`,
    ),
    rule(
      'MP_CHASE',
      chase <= p.maxChaseR + EPSILON,
      `${fmt(chase)} stop distances past the level, at most ${p.maxChaseR}`,
    ),
    rule(
      'MP_NEWS',
      dir.sign * input.newsScore > -config.filters.newsBlock,
      `news score ${fmt(input.newsScore)}`,
    ),
  );
  if (rank) {
    const { reserveFrom } = config.planRank;
    results.push(
      rule(
        'MP_RESERVE',
        rank.verdict === 'PICK' ||
          istMinutesOfDay(snapshot.ts) >= parseHhmm(reserveFrom),
        rank.verdict === 'PICK'
          ? `number ${rank.place} on today's list`
          : `number ${rank.place} on today's list, a reserve: only from ${reserveFrom}`,
      ),
    );
  }
  const failed = failedRequired(results);
  if (failed.length > 0) {
    return skip(
      4,
      `plan: break not confirmed: ${failed.map((r) => r.id).join(',')}`,
    );
  }

  // A limit slightly beyond the close: fills now, never far from the price.
  const tick = input.tickSize;
  const entry = roundToTick(
    dir.shift(snapshot.close, snapshot.close * p.entryOffsetPct),
    tick,
  );
  const stopLoss = roundToTick(dir.back(entry, distance), tick);
  const goal = roundToTick(dir.shift(entry, target), tick);
  const signal: Signal = {
    id: input.newId(),
    symbol: input.symbol,
    side,
    setup: 'MORNING_PLAN',
    entryType: 'LIMIT',
    entry,
    stopLoss,
    riskPerShare: roundToTick(Math.abs(entry - stopLoss), tick),
    // One target for the whole position.
    t1: goal,
    t2: goal,
    sizeMultiplier: rank?.sizeMultiplier ?? 1,
    validUntil: new Date(snapshot.ts.getTime() + CANDLE_MINUTES * MINUTE_MS),
    newsScore: input.newsScore,
    regime,
    rules: [...results],
    rulesVersion: `${config.version}+plan`,
    createdAt: input.createdAt,
  };
  return {
    evaluation: {
      symbol: input.symbol,
      ts: snapshot.ts,
      layer: 4,
      regime,
      bias: input.bias,
      setupTried: ['MORNING_PLAN'],
      results,
      outcome: 'SIGNAL',
    },
    signal,
    // A better place on the list goes first; without a list, the volume decides.
    score: rank ? -rank.place : volume.value,
  };
}

/**
 * Keeps the `free` best signals of one candle, highest score first, and
 * turns the rest into skips: the day's trades are already spoken for.
 */
export function limitPlanned(
  results: readonly EvaluationResult[],
  free: number,
  config: RulesConfig = rules,
): EvaluationResult[] {
  const kept = new Set(
    results
      .filter((r) => r.signal)
      .sort(
        (a, b) =>
          (b.score ?? 0) - (a.score ?? 0) ||
          a.evaluation.symbol.localeCompare(b.evaluation.symbol),
      )
      .slice(0, Math.max(0, free)),
  );
  return results.map((r) => {
    if (!r.signal || kept.has(r)) return r;
    return {
      evaluation: {
        ...r.evaluation,
        results: [
          ...r.evaluation.results,
          rule(
            'MP_LIMIT',
            false,
            `the first ${config.morningPlan.maxTrades} to break are taken; none left for this one`,
          ),
        ],
        outcome: 'SKIPPED',
        reason: 'plan: trade limit reached: MP_LIMIT',
      },
    };
  });
}
