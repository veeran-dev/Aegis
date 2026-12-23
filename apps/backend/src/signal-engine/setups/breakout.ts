import { istMinutesOfDay, parseHhmm } from '../../clock/ist';
import { rules, type RulesConfig } from '../../config/rules';
import type { Side } from '../../types/core';
import type { RuleResult } from '../../types/signal';
import type { SetupEvaluation, StockContext } from '../context';
import { failedRequired, fmt, rule } from '../rule';
import { isVeryLowVolume, soften } from '../scoring';
import { roundToTick } from '../tick';
import { directionOf, type Direction } from '../../shared/direction';
import { volumeRatio } from '../volumeRatio';

/** Absorbs floating-point noise when a price sits exactly on a boundary. */
const EPSILON = 1e-9;

/** Key levels for a breakout: PDH/R1/swing highs for longs, PDL/S1/swing lows for shorts. */
function keyLevels(dir: Direction, ctx: StockContext): number[] {
  const { levels } = ctx;
  return dir.side === 'BUY'
    ? [levels.pdh, levels.r1, ...levels.swingHighs]
    : [levels.pdl, levels.s1, ...levels.swingLows];
}

/**
 * Setup B: level breakout (rules section 6.2, rules B1-B7). Applies from
 * 09:45 to 14:30, never in the lunch window.
 *
 * RETEST mode (default) places a LIMIT at `L + 0.1 x ATR5` right after the
 * breakout candle, valid for `retestCandles`; a failed breakout is handled by
 * the stop at `L - 0.5 x ATR5`.
 */
export function evaluateBreakout(
  ctx: StockContext,
  side: Side,
  options: { lunch: boolean },
  config: RulesConfig = rules,
): SetupEvaluation {
  const dir = directionOf(side);
  const c = ctx.candle;
  const atr5 = c.atr14;
  const minutes = istMinutesOfDay(ctx.now);

  const preconditions: RuleResult[] = [
    rule(
      'B_WINDOW',
      minutes >= parseHhmm(config.time.entryStart) &&
        minutes <= parseHhmm(config.time.setupEnd),
      `breakout window ${config.time.entryStart}-${config.time.setupEnd}`,
    ),
    rule('B_LUNCH', !options.lunch, 'no breakouts in the lunch window'),
  ];
  if (failedRequired(preconditions).length > 0) {
    return { setup: 'LEVEL_BREAKOUT', eligible: false, results: preconditions };
  }

  // B2: nearest key level beyond the price at the start of the candle.
  const reachable = keyLevels(dir, ctx).filter((level) =>
    dir.beyond(level, c.open),
  );
  if (reachable.length === 0) {
    return {
      setup: 'LEVEL_BREAKOUT',
      eligible: true,
      results: [
        ...preconditions,
        rule('B1', ctx.bias === dir.bias, `bias ${ctx.bias}, need ${dir.bias}`),
        rule('B2', false, 'no key level beyond the candle open'),
      ],
    };
  }
  const level = dir.worst(...reachable);

  // B3: the level was approached earlier today and never closed beyond.
  const earlier = ctx.window.slice(0, -1);
  const tolerance = config.breakout.testToleranceAtr * atr5;
  const tested = earlier.some(
    (x) => dir.distance(dir.favourable(x), level) >= -tolerance - EPSILON,
  );
  const closedBeyond = earlier.some((x) => dir.beyond(x.close, level));
  const triggerPrice = dir.shift(level, config.breakout.closeBeyondAtr * atr5);

  const checks: RuleResult[] = [
    rule('B1', ctx.bias === dir.bias, `bias ${ctx.bias}, need ${dir.bias}`),
    rule('B2', true, `key level ${fmt(level)}`),
    rule(
      'B3',
      tested && !closedBeyond,
      `tested earlier: ${tested}, closed beyond earlier: ${closedBeyond}`,
    ),
    rule(
      'B4',
      dir.beyond(c.close, triggerPrice),
      `close ${fmt(c.close)} beyond ${fmt(triggerPrice)}`,
    ),
    rule(
      'B5',
      volumeRatio(c, config).value >= config.breakout.minVolRatio,
      `volume ratio ${fmt(volumeRatio(c, config).value)} >= ${
        config.breakout.minVolRatio
      } [${volumeRatio(c, config).detail}]`,
    ),
    rule(
      'B6',
      c.candleBodyPct >= config.breakout.minBodyPct,
      `body ${fmt(c.candleBodyPct)} >= ${config.breakout.minBodyPct}`,
    ),
    rule(
      'B7',
      dir.beyond(c.close, c.vwap) && dir.beyond(c.ema9, c.ema20),
      `close vs VWAP ${fmt(c.vwap)}, EMA9 ${fmt(c.ema9)} vs EMA20 ${fmt(
        c.ema20,
      )}`,
    ),
  ];
  const results = [
    ...preconditions,
    ...soften(
      checks,
      config,
      isVeryLowVolume(
        volumeRatio(c, config).value,
        config.breakout.minVolRatio,
        config,
      )
        ? ['B5']
        : [],
    ),
  ];
  if (failedRequired(results).length > 0) {
    return { setup: 'LEVEL_BREAKOUT', eligible: true, results };
  }

  const retest = config.breakout.mode === 'RETEST';
  return {
    setup: 'LEVEL_BREAKOUT',
    eligible: true,
    results,
    candidate: {
      setup: 'LEVEL_BREAKOUT',
      side: dir.side,
      entryType: retest ? 'LIMIT' : 'STOP',
      entry: roundToTick(
        retest
          ? dir.shift(level, config.breakout.retestOffsetAtr * atr5)
          : dir.shift(dir.favourable(c), ctx.tickSize),
        ctx.tickSize,
      ),
      structureStop: level,
      stopBuffer: config.breakout.stopAtr * atr5,
      validCandles: retest
        ? config.breakout.retestCandles
        : config.breakout.breakValidCandles,
    },
  };
}
