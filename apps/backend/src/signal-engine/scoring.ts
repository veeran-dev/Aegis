import type { RulesConfig } from '../config/rules';
import type { RuleResult } from '../types/signal';
import { fmt } from './rule';

/**
 * Penalty scoring (config `scoring`): confirmations add penalty points instead
 * of blocking the trade. Only the rules listed here are ever scored. Every
 * other rule stays pass/fail: gates, a setup's defining event, stops, room,
 * news, sector, cooldown, and everything in the risk manager.
 */
export type PenaltyGroup =
  | 'TREND'
  | 'VOLUME'
  | 'EXTENDED'
  | 'DAY_TYPE'
  | 'CANDLE';

type PointsKey =
  | 'regimePts'
  | 'noDirectionPts'
  | 'vwapEmaPts'
  | 'dayTypePts'
  | 'volumePts'
  | 'pullbackVolumePts'
  | 'extendedPts'
  | 'weakCandlePts';

interface ScoredRule {
  group: PenaltyGroup;
  points: PointsKey;
  label: string;
}

const NO_DIRECTION: ScoredRule = {
  group: 'TREND',
  points: 'noDirectionPts',
  label: 'stock has no direction',
};
const VOLUME: ScoredRule = {
  group: 'VOLUME',
  points: 'volumePts',
  label: 'low volume',
};

/** The rules that become penalties, by rule id. */
export const SCORED_RULES: Readonly<Record<string, ScoredRule>> = {
  REGIME_FIT: {
    group: 'TREND',
    points: 'regimePts',
    label: 'Nifty not trending this way',
  },
  A1: NO_DIRECTION,
  B1: NO_DIRECTION,
  C1: NO_DIRECTION,
  A5: { group: 'TREND', points: 'vwapEmaPts', label: 'wrong side of VWAP' },
  B7: { group: 'TREND', points: 'vwapEmaPts', label: 'VWAP/EMAs not aligned' },
  A_DAYTYPE: {
    group: 'DAY_TYPE',
    points: 'dayTypePts',
    label: 'CPR says range day',
  },
  A4: VOLUME,
  B5: VOLUME,
  C6_VOL: VOLUME,
  C4: {
    group: 'VOLUME',
    points: 'pullbackVolumePts',
    label: 'pullback volume high',
  },
  A6: { group: 'EXTENDED', points: 'extendedPts', label: 'far past the range' },
  C7: { group: 'EXTENDED', points: 'extendedPts', label: 'RSI out of range' },
  F1: { group: 'EXTENDED', points: 'extendedPts', label: 'RSI stretched' },
  F3: { group: 'EXTENDED', points: 'extendedPts', label: 'far from VWAP' },
  B6: { group: 'CANDLE', points: 'weakCandlePts', label: 'small candle body' },
};

export const scoringOn = (config: RulesConfig): boolean =>
  config.scoring.mode === 'ON';

/**
 * With scoring on, turns failed scored rules into penalties: no longer
 * required, with their points attached. Otherwise returns `results` unchanged.
 * `veryLowVolume` lists volume rules that failed by a wide margin.
 */
export function soften(
  results: RuleResult[],
  config: RulesConfig,
  veryLowVolume: readonly string[] = [],
): RuleResult[] {
  if (!scoringOn(config)) return results;
  return results.map((r) => {
    const scored = SCORED_RULES[r.id];
    if (!scored) return r;
    if (r.passed) return { ...r, required: false };
    const points = veryLowVolume.includes(r.id)
      ? config.scoring.veryLowVolumePts
      : config.scoring[scored.points];
    return { ...r, required: false, penalty: points };
  });
}

/** True when volume is below `veryLowVolumeFrac` of what the rule asks for. */
export const isVeryLowVolume = (
  value: number,
  needed: number,
  config: RulesConfig,
): boolean => !(value >= config.scoring.veryLowVolumeFrac * needed);

export interface PenaltyScore {
  total: number;
  /** Total below `skipAt`. */
  passed: boolean;
  /** 1 for a clean candidate, `borderlineSizeMult` for a borderline one. */
  sizeMultiplier: number;
  /** e.g. "trend 25 (sideways 15 + no direction 15, capped); volume 15 (...)". */
  breakdown: string;
}

const groupCap = (group: PenaltyGroup, config: RulesConfig): number => {
  const s = config.scoring;
  if (group === 'TREND') return s.trendCap;
  if (group === 'VOLUME') return s.volumeCap;
  if (group === 'EXTENDED') return s.extendedCap;
  return Number.POSITIVE_INFINITY;
};

/** Adds up one candidate's penalties, each group limited to its cap. */
export function scorePenalties(
  results: readonly RuleResult[],
  config: RulesConfig,
): PenaltyScore {
  const groups = new Map<PenaltyGroup, Array<[string, number]>>();
  for (const r of results) {
    const scored = SCORED_RULES[r.id];
    if (!scored || !r.penalty) continue;
    groups.set(scored.group, [
      ...(groups.get(scored.group) ?? []),
      [scored.label, r.penalty],
    ]);
  }
  let total = 0;
  const parts: string[] = [];
  for (const [group, items] of groups) {
    const sum = items.reduce((n, [, points]) => n + points, 0);
    const counted = Math.min(sum, groupCap(group, config));
    total += counted;
    parts.push(
      `${group.toLowerCase().replace('_', ' ')} ${fmt(counted)} (${items
        .map(([label, points]) => `${label} ${fmt(points)}`)
        .join(' + ')}${counted < sum ? ', capped' : ''})`,
    );
  }
  const s = config.scoring;
  return {
    total,
    passed: total < s.skipAt,
    sizeMultiplier: total >= s.halfSizeFrom ? s.borderlineSizeMult : 1,
    breakdown: parts.join('; ') || 'no warning signs',
  };
}
