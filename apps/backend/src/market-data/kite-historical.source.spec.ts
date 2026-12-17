import { KiteHistoricalSource } from './kite-historical.source';
import type { KiteAuthService } from './kite-auth/kite-auth.service';
import type { MarketDataService } from './market-data.service';

function setup(rows: unknown) {
  const getHistoricalData = jest.fn().mockResolvedValue(rows);
  const auth = {
    marketDataClient: () => ({ getHistoricalData }),
  } as unknown as KiteAuthService;
  const lastPrice = jest.fn().mockResolvedValue({ instrumentToken: 2953217 });
  const marketData = { lastPrice } as unknown as MarketDataService;
  return {
    source: new KiteHistoricalSource(auth, marketData),
    getHistoricalData,
    lastPrice,
  };
}

const ist = (time: string) => new Date(`2026-12-17T${time}.000+05:30`);

describe('KiteHistoricalSource', () => {
  it('requests minute bars with IST wall-clock bounds and an exclusive end', async () => {
    const { source, getHistoricalData } = setup([]);

    await source.minuteBars('NSE:TCS', ist('10:00:00'), ist('10:15:00'));

    expect(getHistoricalData).toHaveBeenCalledWith(
      2953217,
      'minute',
      '2026-12-17 10:00:00',
      '2026-12-17 10:14:59',
    );
  });

  it('maps rows, including the raw +0530 date format, and caches the token', async () => {
    const { source, lastPrice } = setup([
      {
        date: '2026-12-17T10:00:00+0530',
        open: 100,
        high: 101,
        low: 99,
        close: 100.5,
        volume: 1_200,
      },
    ]);

    const bars = await source.minuteBars(
      'NSE:TCS',
      ist('10:00:00'),
      ist('10:05:00'),
    );
    await source.minuteBars('NSE:TCS', ist('10:00:00'), ist('10:05:00'));

    expect(bars).toEqual([
      {
        start: ist('10:00:00'),
        open: 100,
        high: 101,
        low: 99,
        close: 100.5,
        volume: 1_200,
      },
    ]);
    expect(lastPrice).toHaveBeenCalledTimes(1);
  });

  it('rejects malformed responses instead of returning bad data', async () => {
    await expect(
      setup({}).source.minuteBars('NSE:TCS', ist('10:00:00'), ist('10:05:00')),
    ).rejects.toThrow(/invalid historical data/);
    await expect(
      setup([
        { date: 'garbage', open: 1, high: 1, low: 1, close: 1, volume: 1 },
      ]).source.minuteBars('NSE:TCS', ist('10:00:00'), ist('10:05:00')),
    ).rejects.toThrow(/invalid minute bar/);
  });
});
