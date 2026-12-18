import type { Direction } from '../shared/direction';

/** `nextResistance` for longs / `nextSupport` for shorts (rules section 2.4). */
export function nextLevelBeyond(
  dir: Direction,
  price: number,
  zones: readonly number[],
  atr5: number,
  offsetAtr = 0.1,
): number | undefined {
  const threshold = dir.shift(price, offsetAtr * atr5);
  const candidates = zones.filter((zone) => dir.beyond(zone, threshold));
  return candidates.length === 0 ? undefined : dir.worst(...candidates);
}
