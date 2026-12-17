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
}
