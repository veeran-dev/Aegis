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
  volRatio: number;
  /** |close - open| / (high - low). */
  candleBodyPct: number;
  /** All indicators are warmed up. */
  ready: boolean;
  /** Derived from a dirty candle. */
  dirty: boolean;
}
