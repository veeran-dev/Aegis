export interface Bar {
  high: number;
  low: number;
  close: number;
}

/**
 * Average true range with Wilder's smoothing. True range is
 * `max(H - L, |H - prevClose|, |L - prevClose|)` (just `H - L` for the first
 * bar). The first ATR is the mean of the first `period` true ranges.
 */
export class Atr {
  private previousClose: number | undefined;
  private count = 0;
  private seedSum = 0;
  private current: number | undefined;

  constructor(private readonly period: number) {
    if (!Number.isInteger(period) || period < 1) {
      throw new RangeError('ATR period must be a positive integer');
    }
  }

  update(bar: Bar): void {
    const range = bar.high - bar.low;
    const trueRange =
      this.previousClose === undefined
        ? range
        : Math.max(
            range,
            Math.abs(bar.high - this.previousClose),
            Math.abs(bar.low - this.previousClose),
          );
    this.previousClose = bar.close;
    this.count += 1;

    if (this.count < this.period) {
      this.seedSum += trueRange;
    } else if (this.count === this.period) {
      this.current = (this.seedSum + trueRange) / this.period;
    } else if (this.current !== undefined) {
      this.current =
        (this.current * (this.period - 1) + trueRange) / this.period;
    }
  }

  isReady(): boolean {
    return this.current !== undefined;
  }

  /** NaN until `period` bars have been seen. */
  value(): number {
    return this.current ?? Number.NaN;
  }
}
