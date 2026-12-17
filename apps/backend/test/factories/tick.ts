import type { KiteTickEvent } from '../../src/market-data/kiteTickerAdapter';
import type { NormalizedTick } from '../../src/types/tick';

/** Decoded Kite tick; `at` is an IST time like "09:17:30" on 2026-12-17. */
export function kiteTickEvent(
  at: string,
  overrides: Partial<KiteTickEvent> & { volume?: number } = {},
): KiteTickEvent {
  const { volume = 0, ...rest } = overrides;
  const ts = new Date(`2026-12-17T${at}.000+05:30`);
  return {
    type: 'tick',
    instrument: 'NSE:TCS',
    instrumentToken: 2953217,
    lastPrice: 100,
    receivedAt: new Date(ts.getTime() + 200).toISOString(),
    exchangeTimestamp: ts.toISOString(),
    tradable: true,
    mode: 'full',
    quote: {
      ohlc: { open: 100, high: 100, low: 100, close: 100 },
      changePercent: 0,
      lastTradedQuantity: 1,
      averageTradedPrice: 100,
      volumeTraded: volume,
      totalBuyQuantity: 0,
      totalSellQuantity: 0,
    },
    lastTradeTimestamp: null,
    openInterest: null,
    depth: null,
    ...rest,
  };
}

/** Builds a normalised tick; `at` is an IST time like "09:17:30" on 2026-12-17. */
export function tick(
  at: string,
  overrides: Partial<NormalizedTick> = {},
): NormalizedTick {
  return {
    symbol: 'NSE:TCS',
    ts: new Date(`2026-12-17T${at}.000+05:30`),
    price: 100,
    cumVolume: 0,
    dayVwap: 100,
    buyQty: 0,
    sellQty: 0,
    ...overrides,
  };
}
