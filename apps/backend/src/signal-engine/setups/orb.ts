import { istMinutesOfDay, parseHhmm } from '../../clock/ist';
import { rules, type RulesConfig } from '../../config/rules';
import type { Side } from '../../types/core';
import type { RuleResult } from '../../types/signal';
import type { SetupEvaluation, StockContext } from '../context';
import { failedRequired, fmt, rule } from '../rule';
import { isVeryLowVolume, soften } from '../scoring';
import { roundToTick } from '../tick';
import { directionOf } from '../../shared/direction';
import { volumeRatio } from '../volumeRatio';

/**
 * Setup A: Opening Range Breakout (rules section 6.1, rules A1-A6).
 * Applies 09:30-10:30 on non-range days when the gap is not already large.
 */
export function evaluateOrb(
  ctx: StockContext,
  side: Side,
  config: RulesConfig = rules,
): SetupEvaluation {
  const dir = directionOf(side);
  const c = ctx.candle;
  const vol = volumeRatio(c, config);
  const { levels } = ctx;
  const minutes = istMinutesOfDay(ctx.now);

  const preconditions: RuleResult[] = soften(
    [
      rule(
        'A_WINDOW',
        minutes >= parseHhmm(config.time.orbStart) &&
          minutes <= parseHhmm(config.time.orbEnd),
        `ORB window ${config.time.orbStart}-${config.time.orbEnd}`,
      ),
      rule(
        'A_DAYTYPE',
        config.orb.dayTypeGate === 'OFF' ||
          levels.dayType !== 'RANGE_LIKELY' ||
          (config.orb.dayTypeGate === 'CPR_OR_TREND' &&
            ctx.regime === (side === 'BUY' ? 'TREND_UP' : 'TREND_DOWN')),
        config.orb.dayTypeGate === 'CPR_OR_TREND'
          ? `day type ${levels.dayType}, regime ${ctx.regime}`
          : `day type ${levels.dayType}`,
      ),
      rule(
        'A_GAP',
        levels.gapPct !== undefined &&
          Math.abs(levels.gapPct) <= config.orb.maxGapPct,
        `gap ${fmt(levels.gapPct ?? Number.NaN)}% (max ${
          config.orb.maxGapPct
        }%)`,
      ),
    ],
    config,
  );
  if (failedRequired(preconditions).length > 0) {
    return { setup: 'ORB', eligible: false, results: preconditions };
  }

  const orh = levels.orh;
  const orl = levels.orl;
  const orSize = levels.orSize;
  if (orh === undefined || orl === undefined || orSize === undefined) {
    return {
      setup: 'ORB',
      eligible: false,
      results: [
        ...preconditions,
        rule('A2', false, 'opening range not available'),
      ],
    };
  }
  const breakLevel = dir.side === 'BUY' ? orh : orl;
  const oppositeLevel = dir.side === 'BUY' ? orl : orh;
  const minSize = config.orb.minOrAtrFrac * levels.atrDaily;
  const maxSize = config.orb.maxOrAtrFrac * levels.atrDaily;

  const checks: RuleResult[] = [
    rule(
      'A1',
      !config.orb.requireBias || ctx.bias === dir.bias,
      config.orb.requireBias
        ? `bias ${ctx.bias}, need ${dir.bias}`
        : `bias ${ctx.bias}; not required (ORB-lite)`,
    ),
    rule(
      'A2',
      orSize >= minSize && orSize <= maxSize,
      `OR size ${fmt(orSize)} within [${fmt(minSize)}, ${fmt(maxSize)}]`,
    ),
    rule(
      'A3',
      dir.beyond(c.close, breakLevel),
      `close ${fmt(c.close)} beyond ${dir.side === 'BUY' ? 'ORH' : 'ORL'} ${fmt(
        breakLevel,
      )}`,
    ),
    rule(
      'A4',
      vol.value >= config.orb.minVolRatio,
      `volume ratio ${fmt(vol.value)} >= ${config.orb.minVolRatio} [${
        vol.detail
      }]`,
    ),
    rule(
      'A5',
      dir.beyond(c.close, c.vwap),
      `close ${fmt(c.close)} vs VWAP ${fmt(c.vwap)}`,
    ),
    rule(
      'A6',
      dir.distance(c.close, breakLevel) <= config.orb.maxChaseAtr * c.atr14,
      `chase ${fmt(dir.distance(c.close, breakLevel))} <= ${fmt(
        config.orb.maxChaseAtr * c.atr14,
      )}`,
    ),
  ];
  const results = [
    ...preconditions,
    ...soften(
      checks,
      config,
      isVeryLowVolume(vol.value, config.orb.minVolRatio, config) ? ['A4'] : [],
    ),
  ];
  if (failedRequired(results).length > 0) {
    return { setup: 'ORB', eligible: true, results };
  }

  return {
    setup: 'ORB',
    eligible: true,
    results,
    candidate: {
      setup: 'ORB',
      side: dir.side,
      entryType: 'STOP',
      entry: roundToTick(
        dir.shift(dir.favourable(c), ctx.tickSize),
        ctx.tickSize,
      ),
      structureStop: dir.best(oppositeLevel, dir.adverse(c)),
      validCandles: config.orb.validCandles,
    },
  };
}
