import type { Bar } from './atr';

interface DirectionalMovement {
  plus: number;
  minus: number;
  trueRange: number;
}

/** Average Directional Index using Wilder smoothing. */
export class Adx {
  private previous: { high: number; low: number; close: number } | undefined;
  private seedCount = 0;
  private trueRangeSeed = 0;
  private plusSeed = 0;
  private minusSeed = 0;
  private smoothedTrueRange: number | undefined;
  private smoothedPlus: number | undefined;
  private smoothedMinus: number | undefined;
  private dxSeedCount = 0;
  private dxSeed = 0;
  private current: number | undefined;

  constructor(private readonly period: number) {
    if (!Number.isInteger(period) || period < 1) {
      throw new RangeError('ADX period must be a positive integer');
    }
  }

  update(bar: Bar): void {
    if (this.previous === undefined) {
      this.previous = { high: bar.high, low: bar.low, close: bar.close };
      return;
    }

    const movement = this.directionalMovement(bar);
    this.previous = { high: bar.high, low: bar.low, close: bar.close };

    if (this.smoothedTrueRange === undefined) {
      this.seed(movement);
      return;
    }

    this.smoothedTrueRange =
      this.smoothedTrueRange -
      this.smoothedTrueRange / this.period +
      movement.trueRange;
    this.smoothedPlus =
      (this.smoothedPlus ?? 0) -
      (this.smoothedPlus ?? 0) / this.period +
      movement.plus;
    this.smoothedMinus =
      (this.smoothedMinus ?? 0) -
      (this.smoothedMinus ?? 0) / this.period +
      movement.minus;
    this.updateDx();
  }

  isReady(): boolean {
    return this.current !== undefined;
  }

  /** NaN until the Wilder ADX seed is complete. */
  value(): number {
    return this.current ?? Number.NaN;
  }

  private directionalMovement(bar: Bar): DirectionalMovement {
    const previous = this.previous;
    if (previous === undefined) {
      throw new Error('ADX previous candle is unavailable');
    }

    const upMove = bar.high - previous.high;
    const downMove = previous.low - bar.low;
    return {
      plus: upMove > downMove && upMove > 0 ? upMove : 0,
      minus: downMove > upMove && downMove > 0 ? downMove : 0,
      trueRange: Math.max(
        bar.high - bar.low,
        Math.abs(bar.high - previous.close),
        Math.abs(bar.low - previous.close),
      ),
    };
  }

  private seed(movement: DirectionalMovement): void {
    this.seedCount += 1;
    this.trueRangeSeed += movement.trueRange;
    this.plusSeed += movement.plus;
    this.minusSeed += movement.minus;
    if (this.seedCount < this.period) return;

    this.smoothedTrueRange = this.trueRangeSeed;
    this.smoothedPlus = this.plusSeed;
    this.smoothedMinus = this.minusSeed;
    this.updateDx();
  }

  private updateDx(): void {
    const trueRange = this.smoothedTrueRange ?? 0;
    const plus =
      trueRange > 0 ? (100 * (this.smoothedPlus ?? 0)) / trueRange : 0;
    const minus =
      trueRange > 0 ? (100 * (this.smoothedMinus ?? 0)) / trueRange : 0;
    const directionalIndex =
      plus + minus > 0 ? (100 * Math.abs(plus - minus)) / (plus + minus) : 0;

    if (this.current === undefined) {
      this.dxSeedCount += 1;
      this.dxSeed += directionalIndex;
      if (this.dxSeedCount === this.period) {
        this.current = this.dxSeed / this.period;
      }
      return;
    }

    this.current =
      (this.current * (this.period - 1) + directionalIndex) / this.period;
  }
}
