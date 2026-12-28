import type { KiteTickEvent } from '../market-data/kiteTickerAdapter';
import { PackedTicksBuilder } from './packedTicks';

const tick = (overrides: Partial<KiteTickEvent> = {}): KiteTickEvent => ({
  type: 'tick',
  instrument: 'NSE:TCS',
  instrumentToken: 11,
  lastPrice: 161.35,
  receivedAt: '2026-12-21T04:40:00.137Z',
  exchangeTimestamp: '2026-12-21T04:40:00.000Z',
  mode: 'full',
  tradable: true,
  quote: {
    ohlc: { open: 162.2, high: 162.95, low: 160.9, close: 163.05 },
    changePercent: -1.0425635,
    lastTradedQuantity: null,
    averageTradedPrice: 161.87,
    volumeTraded: 12_345_678,
    totalBuyQuantity: 0,
    totalSellQuantity: 4_200_000_123,
  },
  lastTradeTimestamp: '2026-12-21T04:39:59.000Z',
  openInterest: { current: 1, dayHigh: 2, dayLow: 0 },
  depth: {
    buy: [
      { quantity: 10, price: 161.3, orders: 2 },
      { quantity: 0, price: 0, orders: 0 },
    ],
    sell: [{ quantity: 7, price: 161.35, orders: 1 }],
  },
  ...overrides,
});

const pack = (...lists: Array<Array<{ id: number; event: KiteTickEvent }>>) =>
  lists
    .reduce((b, rows) => b.addInstrument(rows), new PackedTicksBuilder())
    .build();

describe('PackedTicksBuilder', () => {
  it.each([
    ['a full tick', tick()],
    [
      'an index tick',
      tick({
        mode: 'quote',
        tradable: false,
        depth: null,
        openInterest: null,
        lastTradeTimestamp: null,
      }),
    ],
    [
      'a price-only tick',
      tick({ mode: 'ltp', quote: null, depth: null, openInterest: null }),
    ],
    ['empty depth', tick({ depth: { buy: [], sell: [] } })],
    [
      'timestamps in another format',
      tick({
        lastTradeTimestamp: '2026-12-21T10:09:59+05:30',
        exchangeTimestamp: null,
      }),
    ],
  ])('returns %s exactly as it was', (_name, event) => {
    expect(pack([{ id: 1, event }]).at(0)).toEqual(event);
  });

  it('orders by exchange time, then received time, then row id across stocks', () => {
    const at = (symbol: string, exchange: string, received: string) =>
      tick({
        instrument: symbol,
        exchangeTimestamp: `2026-12-21T04:40:${exchange}.000Z`,
        receivedAt: `2026-12-21T04:40:${received}Z`,
      });
    const series = pack(
      [
        { id: 5, event: at('NSE:A', '01', '01.200') },
        { id: 1, event: at('NSE:A', '02', '02.100') },
      ],
      [
        { id: 9, event: at('NSE:B', '00', '03.000') },
        { id: 4, event: at('NSE:B', '01', '01.200') },
        { id: 8, event: at('NSE:B', '01', '01.100') },
      ],
    );
    expect(
      [...series].map((t) => `${t.instrument} ${t.receivedAt.slice(17, 23)}`),
    ).toEqual([
      'NSE:B 03.000',
      'NSE:B 01.100',
      'NSE:B 01.200',
      'NSE:A 01.200',
      'NSE:A 02.100',
    ]);
    expect(series.length).toBe(5);
    expect(series.at(-1)?.instrument).toBe('NSE:A');
    expect(series.at(5)).toBeUndefined();
  });

  it('keeps ticks correct when storage runs over several blocks', () => {
    const count = 30_000; // about 1.2 blocks
    const rows = Array.from({ length: count }, (_, i) => ({
      id: i,
      event: tick({
        lastPrice: i,
        exchangeTimestamp: new Date(1_800_000_000_000 + i).toISOString(),
      }),
    }));
    const series = pack(rows);
    let wrong = 0;
    for (let i = 0; i < count; i += 1) {
      const t = series.at(i);
      if (t?.lastPrice !== i || t.depth?.sell[0].price !== 161.35) wrong += 1;
    }
    expect(wrong).toBe(0);
  });

  it('keeps both tokens of a stock whose token changed', () => {
    const later = tick({
      instrumentToken: 12,
      exchangeTimestamp: '2026-12-21T05:00:00.000Z',
    });
    const series = pack([
      { id: 1, event: tick() },
      { id: 2, event: later },
    ]);
    expect([...series].map((t) => t.instrumentToken)).toEqual([11, 12]);
  });

  it('is empty without ticks', () => {
    expect([...pack([])]).toEqual([]);
    expect(pack().length).toBe(0);
  });
});
