/** Rounds a price to the nearest multiple of `tick` without float drift. */
export function roundToTick(price: number, tick: number): number {
  if (!(tick > 0)) throw new RangeError('tick must be positive');
  const rounded = Math.round(price / tick) * tick;
  return Math.round(rounded * 1e6) / 1e6;
}
