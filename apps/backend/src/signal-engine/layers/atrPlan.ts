import { istDate } from '../../clock/ist';
import { riskConfig } from '../../config/risk';
import { rules, type RulesConfig } from '../../config/rules';
import { ratesFor } from '../../shared/charges';
import type { Direction } from '../../shared/direction';
import { minimumMove } from '../../shared/tradeCost';
import { fmt, rule } from '../rule';
import { roundToTick } from '../tick';
import { chargesRule } from './chargesRule';
import type { StopOutcome } from './stop';
import type { Targets } from './targets';

/** Absorbs floating-point noise on a value of exactly the limit. */
const EPSILON = 1e-9;

/** Average true range of the latest closed candles, in rupees. */
export interface CandleRanges {
  atr5: number;
  /** Undefined until today's first 15m candle has closed. */
  atr15: number | undefined;
}

const usable = (x: number | undefined): x is number =>
  x !== undefined && Number.isFinite(x) && x > 0;

/**
 * Layer 5 with `atrPlan` on: the stop is the widest of `stopAtr5` x ATR(5m),
 * `stopAtr15` x ATR(15m), the setup's own level, and the closest stop the
 * charges limit allows. The 1.5 x ATR5 cap (S4) does not apply; a trade that
 * needs more than the risk manager's widest stop is skipped.
 */
export function computeAtrStop(
  dir: Direction,
  entry: number,
  structureStop: number,
  { atr5, atr15 }: CandleRanges,
  at: Date,
  tick: number,
  config: RulesConfig = rules,
): StopOutcome {
  const { stopAtr5, stopAtr15, minStopMargin } = config.atrPlan;
  const carried = rule(
    'S1',
    true,
    'every signal carries a stop before any order is sent',
  );
  if (!usable(atr5) || !usable(atr15)) {
    return {
      ok: false,
      results: [
        carried,
        rule('ATR_STOP', false, 'no usable 5m and 15m ATR yet'),
      ],
    };
  }
  const least =
    (minimumMove(ratesFor(istDate(at))).stopPct / 100) * minStopMargin * entry;
  const reasons: Array<[number, string]> = [
    [stopAtr5 * atr5, `${stopAtr5} x 5m ATR ${fmt(atr5)}`],
    [stopAtr15 * atr15, `${stopAtr15} x 15m ATR ${fmt(atr15)}`],
    [dir.distance(entry, structureStop), "the setup's own level"],
    [least, 'moved out to cover the charges'],
  ];
  const [distance, reason] = reasons.reduce((a, b) => (b[0] > a[0] ? b : a));
  const stop = roundToTick(dir.back(entry, distance), tick);
  const risk = roundToTick(Math.abs(entry - stop), tick);
  const widest = riskConfig.maxStopDistancePct;
  const ok = risk > 0 && risk / entry <= widest + EPSILON;
  const results = [
    carried,
    rule(
      'ATR_STOP',
      ok,
      `stop ${fmt(stop)} is ${fmt(
        (risk / entry) * 100,
      )}% away: ${reason}; at most ${fmt(widest * 100)}%`,
    ),
  ];
  return ok ? { ok, stop, risk, results } : { ok: false, results };
}

/**
 * Layer 6 with `atrPlan` on: one target for the whole position,
 * `targetAtr15` x ATR(15m) away. It is never stretched to suit the stop: a
 * stock too quiet for `minTargetR` times its stop is skipped.
 */
export function computeAtrTarget(
  dir: Direction,
  entry: number,
  stop: { stop: number; risk: number },
  atr15: number | undefined,
  at: Date,
  tick: number,
  config: RulesConfig = rules,
): Targets {
  const { targetAtr15, minTargetR } = config.atrPlan;
  const target = roundToTick(
    dir.shift(entry, targetAtr15 * (atr15 ?? Number.NaN)),
    tick,
  );
  const targetR = dir.distance(target, entry) / stop.risk;
  const far = rule(
    'ATR_TARGET',
    targetR >= minTargetR - EPSILON,
    `target ${fmt(target)} (${targetAtr15} x 15m ATR ${fmt(
      atr15 ?? Number.NaN,
    )}) = ${fmt(targetR)}R; needs ${minTargetR}R`,
  );
  return {
    t1: target,
    t2: target,
    results: far.passed
      ? [far, chargesRule('ATR_COST', dir, entry, stop, target, at)]
      : [far],
  };
}
