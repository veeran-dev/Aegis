import { rules, type RulesConfig } from '../../config/rules';
import type { Regime } from '../../types/core';
import type { Bias, RuleResult, SetupName } from '../../types/signal';
import type { Allowed } from '../context';
import { fmt, rule } from '../rule';

export interface NiftyState {
  /** Latest 5m close. */
  close: number;
  /** Session VWAP (mean typical price for the index, which has no volume). */
  vwap: number;
  ema9_15m: number;
  ema20_15m: number;
  /** Change vs the previous close, in percent. */
  dayChangePct: number;
}

/** Layer 1: market regime from the Nifty. */
export function niftyRegime(
  n: NiftyState,
  config: RulesConfig = rules,
): Regime {
  const above = n.close > n.vwap && n.ema9_15m > n.ema20_15m;
  const below = n.close < n.vwap && n.ema9_15m < n.ema20_15m;
  const moved = Math.abs(n.dayChangePct) >= config.regime.minNiftyMovePct;

  if (above && moved) return 'TREND_UP';
  if (below && moved) return 'TREND_DOWN';
  return 'SIDEWAYS';
}

/**
 * Allowed trade directions for a regime. Exception R1-X: a stock with
 * high-impact news (|score| >= 0.5) may trade in its news direction against
 * the regime, at half size.
 */
export function allowedDirections(
  regime: Regime,
  newsScore: number,
  config: RulesConfig = rules,
): Allowed {
  const base: Allowed =
    regime === 'TREND_UP'
      ? { long: true, short: false, sizeMultiplier: 1 }
      : regime === 'TREND_DOWN'
      ? { long: false, short: true, sizeMultiplier: 1 }
      : {
          long: true,
          short: true,
          ...(config.regime.sidewaysSetups === 'ALL'
            ? {}
            : { onlySetups: ['VWAP_PULLBACK'] as SetupName[] }),
          sizeMultiplier: config.regime.sidewaysSizeMult,
        };

  const threshold = config.regime.newsExceptionScore;
  const againstRegime =
    (newsScore >= threshold && !base.long) ||
    (newsScore <= -threshold && !base.short);
  if (!againstRegime) return base;
  return {
    long: base.long || newsScore >= threshold,
    short: base.short || newsScore <= -threshold,
    ...(base.onlySetups ? { onlySetups: base.onlySetups } : {}),
    sizeMultiplier: Math.min(
      base.sizeMultiplier,
      config.regime.newsExceptionSizeMult,
    ),
  };
}

/** Result row for the log: which regime and directions apply. */
export function regimeResult(regime: Regime, allowed: Allowed): RuleResult {
  const directions = [allowed.long ? 'long' : '', allowed.short ? 'short' : '']
    .filter(Boolean)
    .join('+');
  return rule(
    'R1',
    allowed.long || allowed.short,
    `regime ${regime}, allowed ${directions || 'none'}, size x${fmt(
      allowed.sizeMultiplier,
    )}`,
  );
}

/** Intersects a bias with the allowed directions (rules section 5). */
export function intersectBias(bias: Bias, allowed: Allowed): Bias {
  if (bias === 'LONG' && !allowed.long) return 'NONE';
  if (bias === 'SHORT' && !allowed.short) return 'NONE';
  return bias;
}
