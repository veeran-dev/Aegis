/** Indicative NSE equity tick for a previous close, not a substitute for the master. */
export function nseTickSizeForPrice(price: number): number {
  if (!Number.isFinite(price) || price <= 0) {
    throw new RangeError('price must be finite and positive');
  }
  if (price < 250) return 0.01;
  if (price <= 1_000) return 0.05;
  if (price <= 5_000) return 0.1;
  if (price <= 10_000) return 0.5;
  if (price <= 20_000) return 1;
  return 5;
}
