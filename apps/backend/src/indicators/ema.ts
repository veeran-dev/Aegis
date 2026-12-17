/**
 * Exponential moving average. Seeded with the simple average of the first
 * `period` values, then `ema = value * k + previous * (1 - k)`, `k = 2/(n+1)`.
 */
export class Ema {
  private readonly k: number;
  private count = 0;
  private seedSum = 0;
  private current: number | undefined;

  constructor(private readonly period: number) {
    if (!Number.isInteger(period) || period < 1) {
      throw new RangeError('EMA period must be a positive integer');
    }
    this.k = 2 / (period + 1);
  }

  update(value: number): void {
    this.count += 1;
    if (this.count < this.period) {
      this.seedSum += value;
    } else if (this.count === this.period) {
      this.current = (this.seedSum + value) / this.period;
    } else if (this.current !== undefined) {
      this.current = value * this.k + this.current * (1 - this.k);
    }
  }

  isReady(): boolean {
    return this.current !== undefined;
  }

  /** NaN until `period` values have been seen. */
  value(): number {
    return this.current ?? Number.NaN;
  }
}
