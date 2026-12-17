import { istDate } from '../clock/ist';

export interface VwapInput {
  /** Candle start; decides the IST session the candle belongs to. */
  start: Date;
  high: number;
  low: number;
  close: number;
  volume: number;
  /** Sum of price x quantity inside the candle. */
  vwapNumerator: number;
}

/**
 * Session VWAP: cumulative `sum(price x qty) / sum(qty)`, reset at the start
 * of each IST trading day (09:15 candle). Instruments without volume (indices)
 * fall back to the average typical price `(H + L + C) / 3`, which is the
 * time-weighted equivalent.
 */
export class SessionVwap {
  private session: string | undefined;
  private numerator = 0;
  private volume = 0;
  private typicalSum = 0;
  private candles = 0;

  update(input: VwapInput): void {
    const session = istDate(input.start);
    if (session !== this.session) {
      this.session = session;
      this.numerator = 0;
      this.volume = 0;
      this.typicalSum = 0;
      this.candles = 0;
    }
    this.numerator += input.vwapNumerator;
    this.volume += input.volume;
    this.typicalSum += (input.high + input.low + input.close) / 3;
    this.candles += 1;
  }

  /** NaN before the first candle. */
  value(): number {
    if (this.candles === 0) return Number.NaN;
    return this.volume > 0
      ? this.numerator / this.volume
      : this.typicalSum / this.candles;
  }
}
