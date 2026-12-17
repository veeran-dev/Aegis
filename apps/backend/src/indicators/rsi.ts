/**
 * RSI with Wilder's smoothing. The first average gain/loss is the simple mean
 * of the first `period` changes, then `avg = (avg * (n - 1) + x) / n`.
 */
export class Rsi {
  private previousClose: number | undefined;
  private changes = 0;
  private gainSum = 0;
  private lossSum = 0;
  private avgGain: number | undefined;
  private avgLoss: number | undefined;

  constructor(private readonly period: number) {
    if (!Number.isInteger(period) || period < 1) {
      throw new RangeError('RSI period must be a positive integer');
    }
  }

  update(close: number): void {
    const previous = this.previousClose;
    this.previousClose = close;
    if (previous === undefined) return;

    const change = close - previous;
    const gain = Math.max(change, 0);
    const loss = Math.max(-change, 0);
    this.changes += 1;

    if (this.avgGain === undefined || this.avgLoss === undefined) {
      this.gainSum += gain;
      this.lossSum += loss;
      if (this.changes === this.period) {
        this.avgGain = this.gainSum / this.period;
        this.avgLoss = this.lossSum / this.period;
      }
      return;
    }
    this.avgGain = (this.avgGain * (this.period - 1) + gain) / this.period;
    this.avgLoss = (this.avgLoss * (this.period - 1) + loss) / this.period;
  }

  isReady(): boolean {
    return this.avgGain !== undefined;
  }

  /** 0..100, NaN until `period + 1` closes have been seen. */
  value(): number {
    if (this.avgGain === undefined || this.avgLoss === undefined) {
      return Number.NaN;
    }
    if (this.avgLoss === 0) return 100;
    return 100 - 100 / (1 + this.avgGain / this.avgLoss);
  }
}
