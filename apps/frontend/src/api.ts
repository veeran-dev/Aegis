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

const markerKinds = ['bias', 'near_miss', 'signal', 'signal_rejected', 'entry', 'exit', 'stop', 'news'] as const;
export type MarkerKind = (typeof markerKinds)[number];

const timelineEventSchema = z.object({
  id: z.string(),
  kind: z.string(),
  at: z.string(),
  until: z.string().optional(),
  count: z.number().optional(),
  candle: z.string(),
  title: z.string(),
  details: z.array(z.string()),
  tone: z.enum(['neutral', 'info', 'warn', 'bad', 'good']),
  marker: z.enum(markerKinds).optional(),
  side: z.enum(['BUY', 'SELL']).optional(),
  price: z.number().optional(),
});
export type TimelineEvent = z.infer<typeof timelineEventSchema>;

const timelineSchema = z.object({
  symbol: z.string(),
  date: z.string(),
  funnel: z.record(z.number()),
  stoppedAt: z.string().optional(),
  events: z.array(timelineEventSchema),
  overlays: z.object({
    openingRange: z.object({ high: z.number(), low: z.number(), from: z.string(), to: z.string() }).optional(),
    positions: z.array(z.object({
      side: z.enum(['BUY', 'SELL']), entry: z.number(), stop: z.number(), t1: z.number(), t2: z.number(),
      from: z.string(), to: z.string().optional(),
    })),
  }),
});
export type StockTimeline = z.infer<typeof timelineSchema>;

const pickTradesSchema = z.object({
  enabled: z.boolean(),
  newsRead: z.boolean().optional(),
  newsExit: z.boolean().optional(),
  newsProblem: z.string().optional(),
  trades: z.array(z.object({
    tradeDate: z.string(),
    symbol: z.string(),
    kind: z.enum(['INTRADAY', 'SWING']),
    side: z.enum(['BUY', 'SELL']),
    status: z.enum(['WAITING', 'OPEN', 'CLOSED', 'SKIPPED']),
    plannedQuantity: z.number(),
    quantity: z.number().optional(),
    entryPrice: z.number().optional(),
    stopPrice: z.number().optional(),
    targetPrice: z.number().optional(),
    lastPrice: z.number().optional(),
    exitPrice: z.number().optional(),
    exitReason: z.string().optional(),
    netPnl: z.number().optional(),
    note: z.string().optional(),
    news: z.array(z.object({
      id: z.string(), at: z.string(), impact: z.string(), sentiment: z.number(), summary: z.string(), against: z.boolean(),
    })).optional(),
    newsRule: z.object({ at: z.string(), price: z.number().optional(), netPnl: z.number().optional() }).optional(),
  })),
});
export type PickTrades = z.infer<typeof pickTradesSchema>;
export type PickTrade = PickTrades['trades'][number];

/** Paper trades of the chosen daily picks (read-only). */
export const getPickTrades = (signal?: AbortSignal) => get('/health/pick-trades', pickTradesSchema, signal);

/** One stock's decision timeline for a day (read-only). */
export const getTimeline = (symbol: string, date: string, signal?: AbortSignal) =>
  get(`/api/analytics/timeline?${new URLSearchParams({ symbol, date })}`, timelineSchema, signal);
