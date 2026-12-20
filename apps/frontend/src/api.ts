import { z } from 'zod';

const depthLevel = z.object({ price: z.number(), quantity: z.number(), orders: z.number() });
export const tickSchema = z.object({
  type: z.literal('tick'),
  instrument: z.string(),
  lastPrice: z.number(),
  receivedAt: z.string(),
  exchangeTimestamp: z.string().nullable(),
  quote: z.object({ changePercent: z.number().nullable(), volumeTraded: z.number().nullable() }).nullable(),
  depth: z.object({ buy: z.array(depthLevel), sell: z.array(depthLevel) }).nullable(),
});
export type Tick = z.infer<typeof tickSchema>;

export const streamSchema = z.discriminatedUnion('type', [
  tickSchema,
  z.object({ type: z.literal('status'), status: z.string() }),
  z.object({ type: z.literal('freshness'), instrument: z.string(), state: z.enum(['unknown', 'fresh', 'stale']) }),
]);
export type StreamEvent = z.infer<typeof streamSchema>;

const statusSchema = z.object({
  status: z.string(),
  watchlist: z.array(z.string()),
  freshness: z.record(z.string()),
  live: z.boolean(),
  lastGap: z.object({ detectedAt: z.string(), recoveredAt: z.string().nullable() }).nullable(),
});
export type CollectorStatus = z.infer<typeof statusSchema>;

const healthSchema = z.object({
  trading: z.object({ enabled: z.boolean(), running: z.boolean(), mode: z.string(), killSwitch: z.boolean() }),
  feed: z.object({ status: z.string(), live: z.boolean() }),
});
export type Health = z.infer<typeof healthSchema>;

const candlesSchema = z.array(z.object({
  start: z.string(), end: z.string(), open: z.number(), high: z.number(),
  low: z.number(), close: z.number(), volume: z.number(),
  volumeComplete: z.boolean(), tickCount: z.number(), closed: z.boolean(),
}));
export type Candle = z.infer<typeof candlesSchema>[number];

async function get<T>(url: string, schema: z.ZodType<T>, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, { cache: 'no-store', signal });
  if (!response.ok) throw new Error(`Request failed (HTTP ${response.status})`);
  return schema.parse(await response.json());
}

export const getStatus = (signal?: AbortSignal) => get('/market-data/status', statusSchema, signal);
export const getHealth = (signal?: AbortSignal) => get('/health', healthSchema, signal);
export const getCandles = (instrument: string, timeframe: string, signal?: AbortSignal) =>
  get(`/market-data/candles?${new URLSearchParams({ instrument, timeframe })}`, candlesSchema, signal);
