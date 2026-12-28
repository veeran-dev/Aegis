import { rules, type RulesConfig } from '../config/rules';
import type { LevelsSnapshot } from '../types/levels';
import type { Direction } from './direction';

/** Absorbs floating-point noise on a value of exactly the limit. */
const EPSILON = 1e-9;

/**
 * The price levels ahead of a trade, nearest first: R1 to R3, S1 to S3, the
 * pivot, the previous day's high and low and the daily swings. R3 and S3 are
 * the classic third pivots. A level closer than `room.levelReachedPct` counts
 * as already reached.
 */
export function levelsAhead(
  dir: Direction,
  entry: number,
  levels: LevelsSnapshot,
  config: RulesConfig = rules,
): Array<{ name: string; price: number }> {
  const reached = (config.room.levelReachedPct / 100) * entry;
  const { pivot, pdh, pdl } = levels;
  const named: Array<[string, number]> = [
    ['R1', levels.r1],
    ['R2', levels.r2],
    ['R3', pdh + 2 * (pivot - pdl)],
    ['S1', levels.s1],
    ['S2', levels.s2],
    ['S3', pdl - 2 * (pdh - pivot)],
    ['pivot', pivot],
    ["previous day's high", pdh],
    ["previous day's low", pdl],
    ...levels.swingHighs.map((p): [string, number] => ['swing high', p]),
    ...levels.swingLows.map((p): [string, number] => ['swing low', p]),
  ];
  return named
    .filter(([, price]) => dir.distance(price, entry) >= reached - EPSILON)
    .map(([name, price]) => ({ name, price }))
    .sort((a, b) => dir.distance(a.price, b.price));
}
