export interface NormalizedTick {
  symbol: string;
  /** Exchange timestamp. */
  ts: Date;
  price: number;
  cumVolume: number;
  dayVwap: number;
  bestBid?: number;
  bestAsk?: number;
  buyQty: number;
  sellQty: number;
  /** Quantity visible in the 5-level order book (buy side / sell side). */
  depthBuyQty?: number;
  depthSellQty?: number;
  /**
   * Exchange-reported session open/high/low (absent when the packet has none
   * or the exchange reports 0). The high and low let candle builders catch
   * extremes that happened between two observed ticks.
   */
  dayOpen?: number;
  dayHigh?: number;
  dayLow?: number;
}
