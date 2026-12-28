import { istDate } from '../../clock/ist';
import { riskConfig } from '../../config/risk';
import { rules, type RulesConfig } from '../../config/rules';
import { ratesFor } from '../../shared/charges';
import type { Direction } from '../../shared/direction';
import { levelsAhead } from '../../shared/levelsAhead';
import { minimumMove } from '../../shared/tradeCost';
import type { IndicatorSnapshot } from '../../types/indicators';
import type { LevelsSnapshot } from '../../types/levels';
import type { RuleResult } from '../../types/signal';
import type { SetupCandidate } from '../context';
import { fmt, rule } from '../rule';
import { roundToTick } from '../tick';
import { roomAhead } from '../tradePlan';
import { chargesRule } from './chargesRule';
import type { StopOutcome } from './stop';
import type { Targets } from './targets';

/** Absorbs floating-point noise on a value of exactly the limit. */
const EPSILON = 1e-9;
const MINUTE_MS = 60_000;
/** A 15-minute setup may be entered until the next 15-minute candle closes. */
const SETUP_LIFE_MS = 15 * MINUTE_MS;

/** The candles the setups are looked for on. */
export interface SetupView {
  candle: IndicatorSnapshot;
  window: readonly IndicatorSnapshot[];
}

const closedBefore = (
  snapshot: IndicatorSnapshot,
  longer: readonly IndicatorSnapshot[] | undefined,
) => (longer ?? []).filter((c) => c.ts.getTime() < snapshot.ts.getTime());

/**
 * The last 15-minute candle that closed before the 5-minute candle
 * `snapshot`. Undefined when there is none, or it is dirty or too old.
 */
export function latestLonger(
  snapshot: IndicatorSnapshot,
  longer: readonly IndicatorSnapshot[] | undefined,
): IndicatorSnapshot | undefined {
  const candle = closedBefore(snapshot, longer).at(-1);
  return candle &&
    !candle.dirty &&
    snapshot.ts.getTime() - candle.ts.getTime() <= SETUP_LIFE_MS
    ? candle
    : undefined;
}

/**
 * Off: the 5-minute candles. With `biggerMoves` on: today's 15-minute candles
 * that closed before the 5-minute candle `snapshot`, so that candle can time
 * the entry. Undefined when there is no usable 15-minute candle.
 */
export function setupView(
  snapshot: IndicatorSnapshot,
  window: readonly IndicatorSnapshot[],
  longer: readonly IndicatorSnapshot[] | undefined,
  config: RulesConfig = rules,
): SetupView | undefined {
  if (!config.biggerMoves.enabled) return { candle: snapshot, window };
  const candle = latestLonger(snapshot, longer);
  if (!candle) return undefined;
  return { candle, window: closedBefore(snapshot, longer) };
}

/**
 * Times the entry of a 15-minute setup: the 5-minute candle after it must
 * close in the trade's direction and beyond the close of the setup candle.
 * The order then goes one tick beyond that 5-minute candle.
 */
export function timeEntry(
  dir: Direction,
  candidate: SetupCandidate,
  setupCandle: IndicatorSnapshot,
  snapshot: IndicatorSnapshot,
  tick: number,
  config: RulesConfig = rules,
): { result: RuleResult; candidate: SetupCandidate } {
  const ok =
    dir.beyond(snapshot.close, snapshot.open) &&
    dir.beyond(snapshot.close, setupCandle.close);
  return {
    result: rule(
      'BIG_ENTRY',
      ok,
      `5m candle ${fmt(snapshot.open)} to ${fmt(snapshot.close)}, needs a ${
        dir.side === 'BUY' ? 'rise above' : 'fall below'
      } the 15m setup close ${fmt(setupCandle.close)}`,
    ),
    candidate: {
      ...candidate,
      entryType: 'STOP',
      entry: roundToTick(dir.shift(dir.favourable(snapshot), tick), tick),
      validCandles: config.biggerMoves.entryValidCandles,
    },
  };
}

/**
 * The price that proves the idea wrong: the latest swing of today's 15-minute
 * candles (for a buy, a low with a higher low on both sides), or today's
 * extreme when there is no swing yet.
 */
export function latestSwing(
  dir: Direction,
  candles: readonly IndicatorSnapshot[],
  window: readonly IndicatorSnapshot[],
): number {
  const lows = candles.map((c) => dir.adverse(c));
  for (let i = lows.length - 2; i > 0; i -= 1) {
    if (dir.beyond(lows[i - 1], lows[i]) && dir.beyond(lows[i + 1], lows[i])) {
      return lows[i];
    }
  }
  return dir.worst(...window.map((s) => dir.adverse(s)));
}

/**
 * Layer 5 with `biggerMoves` on. The stop sits beyond the latest 15-minute swing
 * and the setup's own level, and never closer than the charges limit needs.
 * The 1.5 x ATR5 cap (S4) does not apply; the widest stop is the risk
 * manager's own limit, and a trade that needs more is skipped.
 */
export function computeBigStop(
  dir: Direction,
  entry: number,
  structureStop: number,
  candles: readonly IndicatorSnapshot[],
  window: readonly IndicatorSnapshot[],
  at: Date,
  tick: number,
  config: RulesConfig = rules,
): StopOutcome {
  const { bufferPct, minStopMargin } = config.biggerMoves;
  const swing = latestSwing(dir, candles, window);
  const wrong = dir.worst(swing, structureStop);
  const beyond = dir.distance(
    entry,
    dir.back(wrong, (bufferPct / 100) * wrong),
  );
  const least =
    (minimumMove(ratesFor(istDate(at))).stopPct / 100) * minStopMargin * entry;
  const stop = roundToTick(dir.back(entry, Math.max(beyond, least)), tick);
  const risk = roundToTick(Math.abs(entry - stop), tick);
  const widest = riskConfig.maxStopDistancePct;
  const ok = risk > 0 && risk / entry <= widest + EPSILON;
  const results = [
    rule('S1', true, 'every signal carries a stop before any order is sent'),
    rule(
      'BIG_STOP',
      ok,
      `stop ${fmt(stop)} is ${fmt((risk / entry) * 100)}% away, ${
        beyond < least
          ? 'moved out to cover the charges'
          : `beyond the swing ${fmt(swing)} and the setup's level ${fmt(
              structureStop,
            )}`
      }; at most ${fmt(widest * 100)}%`,
    ),
  ];
  return ok ? { ok, stop, risk, results } : { ok: false, results };
}

/**
 * Layer 6 with `biggerMoves` on: one target for the whole position, just
 * before the first level ahead (R1, then R2, R3 for a buy; S1, S2, S3 for a
 * sell) that is at least `biggerMoves.minTargetR` times the stop away, or
 * where the usual daily move ends if that is nearer. Fails when even that is
 * too close, or when the charges are too large.
 */
export function computeLevelTarget(
  dir: Direction,
  entry: number,
  stop: { stop: number; risk: number },
  levels: LevelsSnapshot,
  window: readonly IndicatorSnapshot[],
  at: Date,
  tick: number,
  config: RulesConfig = rules,
): Targets {
  const { risk } = stop;
  const { dailyMoveLeft } = roomAhead(
    { side: dir.side, entry },
    levels,
    window,
    config,
  );
  // Just before the level, where others take their profit.
  const before = (price: number) =>
    dir.distance(price, entry) - config.targets.levelOffsetR * risk;
  const ahead = levelsAhead(dir, entry, levels, config);
  const level = ahead.find(
    (l) => before(l.price) >= config.biggerMoves.minTargetR * risk - EPSILON,
  );
  const toLevel = level ? before(level.price) : Infinity;
  const atLevel = toLevel <= dailyMoveLeft;
  const target = roundToTick(
    dir.shift(entry, Math.min(toLevel, dailyMoveLeft)),
    tick,
  );
  const passed = ahead.filter((l) => dir.distance(target, l.price) > EPSILON);
  const targetR = dir.distance(target, entry) / risk;
  const needed = config.biggerMoves.minTargetR;
  const roomResult = rule(
    'BIG_TARGET',
    targetR >= needed - EPSILON,
    `target ${fmt(target)} = ${fmt(targetR)}R, ${
      atLevel && level
        ? `just before the ${level.name} ${fmt(level.price)}`
        : 'where the usual daily move ends'
    }; needs ${needed}R${
      passed.length > 0
        ? `; nearer levels: ${passed
            .map((l) => `${l.name} ${fmt(l.price)}`)
            .join(', ')}`
        : ''
    }`,
  );
  const results: RuleResult[] = [roomResult];
  if (roomResult.passed) {
    results.push(chargesRule('BIG_COST', dir, entry, stop, target, at));
  }
  return { t1: target, t2: target, results };
}
