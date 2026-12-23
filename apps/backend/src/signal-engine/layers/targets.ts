import { rules, type RulesConfig } from '../../config/rules';
import type { RuleResult } from '../../types/signal';
import { nextLevelBeyond } from '../levelsUtil';
import { fmt, rule } from '../rule';
import type { Direction } from '../../shared/direction';
import { roundToTick } from '../tick';

export interface Targets {
  t1: number;
  t2: number;
  results: RuleResult[];
}

/**
 * Layer 6: targets (rules section 9, rules T1-T4). T1 is +1R (50% exit, done
 * by execution); T2 is the nearer of +2R and just before the next level. T4
 * (trailing on trend days) is an execution decision.
 */
export function computeTargets(
  dir: Direction,
  entry: number,
  risk: number,
  zones: readonly number[],
  atr5: number,
  tick: number,
  config: RulesConfig = rules,
): Targets {
  const t = config.targets;
  const t1 = dir.shift(entry, t.t1R * risk);
  const rTarget = dir.shift(entry, t.t2R * risk);

  const level = nextLevelBeyond(dir, entry, zones, atr5);
  let t2 = rTarget;
  if (level !== undefined) {
    const beforeLevel = dir.back(level, t.levelOffsetR * risk);
    if (dir.distance(beforeLevel, entry) < dir.distance(rTarget, entry)) {
      t2 = beforeLevel;
    }
  }

  const rounded1 = roundToTick(t1, tick);
  const rounded2 = roundToTick(t2, tick);
  const t2R = dir.distance(rounded2, entry) / risk;
  return {
    t1: rounded1,
    t2: rounded2,
    results: [
      rule(
        'T1',
        true,
        `T1 ${fmt(rounded1)} = entry + ${t.t1R}R, exit ${t.t1ExitFrac * 100}%`,
        false,
      ),
      rule(
        'T2',
        true,
        `T2 ${fmt(rounded2)} = ${fmt(t2R)}R (min of ${
          t.t2R
        }R and the next level)`,
        false,
      ),
      rule(
        'T3',
        t2R >= config.filters.minRoomR,
        `T2 is ${fmt(t2R)}R; below ${
          config.filters.minRoomR
        }R means the level is too close (F2 guards this)`,
        false,
      ),
    ],
  };
}
