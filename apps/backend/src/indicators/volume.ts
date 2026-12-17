/** Simple moving average of the last `period` volumes (current bar included). */
export class VolumeSma {
  private readonly window: number[] = [];
  private sum = 0;

  constructor(private readonly period: number) {
    if (!Number.isInteger(period) || period < 1) {
      throw new RangeError('Volume SMA period must be a positive integer');
    }
  }

  update(volume: number): void {
    this.window.push(volume);
    this.sum += volume;
    if (this.window.length > this.period) {
      this.sum -= this.window.shift() ?? 0;
    }
  }

  isReady(): boolean {
    return this.window.length === this.period;
  }

  /** NaN until `period` volumes have been seen. */
  value(): number {
    return this.isReady() ? this.sum / this.period : Number.NaN;
  }
}
