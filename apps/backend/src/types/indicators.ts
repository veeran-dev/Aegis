import type { IntradayTimeframe } from './core';

export interface IndicatorSnapshot {
  symbol: string;
  timeframe: IntradayTimeframe;
  /** Candle end. */
  ts: Date;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  vwap: number;
  ema9: number;
  ema20: number;
  rsi14: number;
  atr14: number;
  /** NaN while warming; optional for older snapshots without ADX. */
  adx14?: number;
  volSma20: number;
  /** Candle volume / average of the previous 20 candles. */
  volRatio: number;
  /**
   * Candle volume / the median volume of the same slot (e.g. 11:40) over the
   * previous sessions; NaN without a baseline. Optional for older snapshots.
   */
  volRatioTod?: number;
  /** Sessions behind `volRatioTod` (0 when there is no baseline). */
  volTodSessions?: number;
  /** |close - open| / (high - low). */
  candleBodyPct: number;
  /** All indicators are warmed up. */
  ready: boolean;
  /** Derived from a dirty candle. */
  dirty: boolean;
}
