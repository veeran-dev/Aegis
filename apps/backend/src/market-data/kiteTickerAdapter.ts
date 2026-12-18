import type { StreamEvent } from './kite-stream.service';
import type { NormalizedTick } from '../types/tick';

export type KiteTickEvent = Extract<StreamEvent, { type: 'tick' }>;

/**
 * Maps a decoded Kite tick to the pipeline's `NormalizedTick`, isolating Kite
 * field names from the rest of the system.
 *
 * Returns null when the tick has no exchange timestamp: candle buckets come
 * from exchange time only, never from the local clock.
 */
export function toNormalizedTick(event: KiteTickEvent): NormalizedTick | null {
  if (event.exchangeTimestamp === null) return null;
  const ts = new Date(event.exchangeTimestamp);
  if (Number.isNaN(ts.getTime())) return null;

  const tick: NormalizedTick = {
    symbol: event.instrument,
    ts,
    price: event.lastPrice,
    cumVolume: event.quote?.volumeTraded ?? 0,
    dayVwap: event.quote?.averageTradedPrice ?? 0,
    buyQty: event.quote?.totalBuyQuantity ?? 0,
    sellQty: event.quote?.totalSellQuantity ?? 0,
  };
  const bestBid = bestPrice(event.depth?.buy);
  const bestAsk = bestPrice(event.depth?.sell);
  if (bestBid !== undefined) tick.bestBid = bestBid;
  if (bestAsk !== undefined) tick.bestAsk = bestAsk;
  if (event.depth) {
    tick.depthBuyQty = totalQuantity(event.depth.buy);
    tick.depthSellQty = totalQuantity(event.depth.sell);
  }
  const ohlc = event.quote?.ohlc;
  if (ohlc && ohlc.open > 0) tick.dayOpen = ohlc.open;
  if (ohlc && ohlc.high > 0) tick.dayHigh = ohlc.high;
  if (ohlc && ohlc.low > 0) tick.dayLow = ohlc.low;
  return tick;
}

function bestPrice(
  levels: ReadonlyArray<{ quantity: number; price: number }> | undefined,
): number | undefined {
  const top = levels?.[0];
  return top && top.quantity > 0 && top.price > 0 ? top.price : undefined;
}

function totalQuantity(levels: ReadonlyArray<{ quantity: number }>): number {
  return levels.reduce((sum, level) => sum + level.quantity, 0);
}
