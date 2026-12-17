import { MarketTickStore } from './market-tick.store';

const query = jest.fn();
const end = jest.fn();

jest.mock('pg', () => ({
  Pool: jest.fn().mockImplementation(() => ({
    on: jest.fn(),
    query,
    end,
  })),
}));

describe('MarketTickStore', () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.DATABASE_URL = 'postgresql://localhost/test';
    query.mockResolvedValue({});
    end.mockResolvedValue(undefined);
  });

  afterAll(() => {
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
  });

  it('stores the decoded quote and depth alongside the existing tick fields', async () => {
    const store = new MarketTickStore();
    await store.ensureReady();
    await store.save({
      type: 'tick',
      instrument: 'NSE:TCS',
      instrumentToken: 123,
      lastPrice: 100,
      receivedAt: '2026-12-15T10:00:00.000Z',
      exchangeTimestamp: '2026-12-15T10:00:00.000Z',
      tradable: true,
      mode: 'full',
      quote: {
        ohlc: { open: 100, high: 101, low: 99, close: 100 },
        changePercent: 0,
        lastTradedQuantity: 2,
        averageTradedPrice: 100,
        volumeTraded: 1000,
        totalBuyQuantity: 100,
        totalSellQuantity: 200,
      },
      lastTradeTimestamp: null,
      openInterest: { current: 0, dayHigh: 0, dayLow: 0 },
      depth: { buy: [{ quantity: 3, price: 99, orders: 1 }], sell: [] },
    });

    const [sql, values] = query.mock.calls[1];
    expect(sql).toContain('market_data');
    expect(JSON.parse(values[5])).toMatchObject({
      mode: 'full',
      quote: { volumeTraded: 1000 },
      depth: { buy: [{ quantity: 3, price: 99, orders: 1 }] },
    });
    await store.close();
  });
});
