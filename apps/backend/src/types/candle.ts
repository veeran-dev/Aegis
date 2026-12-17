import type { IntradayTimeframe } from './core';

export type CandleSource = 'live' | 'backfill';

export interface Candle {
  symbol: string;
  timeframe: IntradayTimeframe;
  start: Date;
  end: Date;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  /** Sum of price x quantity inside the bucket, used for session VWAP. */
  vwapNumerator: number;
  tickCount: number;
  /** Overlaps a feed gap and has not been repaired yet. */
  dirty: boolean;
  source: CandleSource;
}

export interface CandleRepaired {
  symbol: string;
  from: Date;
  to: Date;
}

/** One exchange trading day. `tradeDate` is the IST calendar date. */
export interface DailyCandle {
  symbol: string;
  tradeDate: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}
