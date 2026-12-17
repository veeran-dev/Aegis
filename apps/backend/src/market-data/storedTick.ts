import { z } from 'zod';
import type { KiteTickEvent } from './kiteTickerAdapter';

const depthLevel = z.object({
  quantity: z.number(),
  price: z.number(),
  orders: z.number(),
});

const quote = z.object({
  ohlc: z.object({
    open: z.number(),
    high: z.number(),
    low: z.number(),
    close: z.number(),
  }),
  changePercent: z.number().nullable(),
  lastTradedQuantity: z.number().nullable(),
  averageTradedPrice: z.number().nullable(),
  volumeTraded: z.number().nullable(),
  totalBuyQuantity: z.number().nullable(),
  totalSellQuantity: z.number().nullable(),
});

/** Shape of `market_ticks.market_data`, as written by MarketTickStore.save. */
const marketData = z.object({
  mode: z.enum(['ltp', 'quote', 'full']),
  tradable: z.boolean(),
  quote: quote.nullable(),
  lastTradeTimestamp: z.string().nullable(),
  openInterest: z
    .object({ current: z.number(), dayHigh: z.number(), dayLow: z.number() })
    .nullable(),
  depth: z
    .object({ buy: z.array(depthLevel), sell: z.array(depthLevel) })
    .nullable(),
});

export interface StoredTickRow {
  received_at: Date;
  exchange_timestamp: Date | null;
  instrument: string;
  instrument_token: string | number;
  last_price: string | number;
  market_data: unknown;
}

/**
 * Rebuilds the decoded tick event from a `market_ticks` row so replay runs
 * through exactly the same adapter as live data. Returns null for rows that
 * cannot be replayed (no market data payload or an unexpected shape).
 */
export function tickEventFromRow(row: StoredTickRow): KiteTickEvent | null {
  const parsed = marketData.safeParse(row.market_data);
  if (!parsed.success) return null;
  return {
    type: 'tick',
    instrument: row.instrument,
    instrumentToken: Number(row.instrument_token),
    lastPrice: Number(row.last_price),
    receivedAt: row.received_at.toISOString(),
    exchangeTimestamp: row.exchange_timestamp?.toISOString() ?? null,
    ...parsed.data,
  };
}
