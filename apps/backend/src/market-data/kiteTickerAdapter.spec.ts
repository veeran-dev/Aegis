import { toNormalizedTick, type KiteTickEvent } from './kiteTickerAdapter';
import { tickEventFromRow } from './storedTick';

function kiteTick(overrides: Partial<KiteTickEvent> = {}): KiteTickEvent {
  return {
    type: 'tick',
    instrument: 'NSE:TCS',
    instrumentToken: 2953217,
    lastPrice: 3_250.5,
    receivedAt: '2026-12-17T04:00:01.200Z',
    exchangeTimestamp: '2026-12-17T04:00:01.000Z',
    tradable: true,
    mode: 'full',
    quote: {
      ohlc: { open: 3_240, high: 3_260, low: 3_235, close: 3_230 },
      changePercent: 0.63,
      lastTradedQuantity: 5,
      averageTradedPrice: 3_248.25,
      volumeTraded: 120_000,
      totalBuyQuantity: 40_000,
      totalSellQuantity: 55_000,
    },
    lastTradeTimestamp: null,
    openInterest: null,
    depth: {
      buy: [{ quantity: 10, price: 3_250, orders: 2 }],
      sell: [{ quantity: 7, price: 3_250.75, orders: 1 }],
    },
    ...overrides,
  };
}

describe('toNormalizedTick', () => {
  it('maps Kite fields to the pipeline contract', () => {
    expect(toNormalizedTick(kiteTick())).toEqual({
      symbol: 'NSE:TCS',
      ts: new Date('2026-12-17T04:00:01.000Z'),
      price: 3_250.5,
      cumVolume: 120_000,
      dayVwap: 3_248.25,
      buyQty: 40_000,
      sellQty: 55_000,
      bestBid: 3_250,
      bestAsk: 3_250.75,
      dayOpen: 3_240,
      dayHigh: 3_260,
      dayLow: 3_235,
      depthBuyQty: 10,
      depthSellQty: 7,
    });
  });

  it('maps the exchange day open/high/low, ignoring zeros', () => {
    expect(toNormalizedTick(kiteTick())).toMatchObject({
      dayOpen: 3_240,
      dayHigh: 3_260,
      dayLow: 3_235,
    });

    const zeroed = toNormalizedTick(
      kiteTick({
        quote: {
          ...(kiteTick().quote as NonNullable<KiteTickEvent['quote']>),
          ohlc: { open: 0, high: 0, low: 0, close: 0 },
        },
      }),
    );
    expect(zeroed).not.toHaveProperty('dayOpen');
    expect(zeroed).not.toHaveProperty('dayHigh');
    expect(zeroed).not.toHaveProperty('dayLow');
  });

  it('returns null without an exchange timestamp (never falls back to local time)', () => {
    expect(toNormalizedTick(kiteTick({ exchangeTimestamp: null }))).toBeNull();
  });

  it('defaults volume and quantities to 0 for index/ltp packets and omits bid/ask', () => {
    const tick = toNormalizedTick(kiteTick({ quote: null, depth: null }));

    expect(tick).toMatchObject({ cumVolume: 0, dayVwap: 0, buyQty: 0 });
    expect(tick).not.toHaveProperty('bestBid');
    expect(tick).not.toHaveProperty('bestAsk');
  });

  it('ignores empty depth levels', () => {
    const tick = toNormalizedTick(
      kiteTick({
        depth: {
          buy: [{ quantity: 0, price: 0, orders: 0 }],
          sell: [{ quantity: 5, price: 3_251, orders: 1 }],
        },
      }),
    );

    expect(tick).not.toHaveProperty('bestBid');
    expect(tick?.bestAsk).toBe(3_251);
  });
});

describe('tickEventFromRow', () => {
  const stored = kiteTick();
  const row = {
    received_at: new Date(stored.receivedAt),
    exchange_timestamp: new Date(stored.exchangeTimestamp as string),
    instrument: stored.instrument,
    instrument_token: '2953217',
    last_price: '3250.50',
    market_data: {
      mode: stored.mode,
      tradable: stored.tradable,
      quote: stored.quote,
      lastTradeTimestamp: stored.lastTradeTimestamp,
      openInterest: stored.openInterest,
      depth: stored.depth,
    },
  };

  it('rebuilds the live tick event so replay shares the live adapter', () => {
    const event = tickEventFromRow(row);

    expect(event).toEqual(stored);
    expect(event && toNormalizedTick(event)?.cumVolume).toBe(120_000);
  });

  it('returns null for rows without a usable market_data payload', () => {
    expect(tickEventFromRow({ ...row, market_data: null })).toBeNull();
    expect(tickEventFromRow({ ...row, market_data: { mode: 'x' } })).toBeNull();
  });
});
