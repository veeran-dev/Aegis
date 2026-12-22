import { sessionCandles } from '../../test/factories/candle';
import { PreloadedHistorySource } from './dayData';

describe('PreloadedHistorySource', () => {
  const source = new PreloadedHistorySource({
    daily: [
      {
        symbol: 'NSE:TCS',
        tradeDate: '2026-12-16',
        open: 1,
        high: 2,
        low: 0.5,
        close: 1.5,
        volume: 10,
      },
      {
        symbol: 'NSE:TCS',
        tradeDate: '2026-12-15',
        open: 1,
        high: 2,
        low: 0.5,
        close: 1.2,
        volume: 9,
      },
      {
        symbol: 'NSE:INFY',
        tradeDate: '2026-12-16',
        open: 1,
        high: 2,
        low: 0.5,
        close: 1,
        volume: 1,
      },
    ],
    intraday: [
      ...sessionCandles({ date: '2026-12-16', timeframe: '5m' }),
      ...sessionCandles({ date: '2026-12-16', timeframe: '15m' }),
    ],
  });
  const from = new Date('2026-12-01T00:00:00.000+05:30');
  const to = new Date('2026-12-17T00:00:00.000+05:30');

  it('serves daily bars at IST midnight, oldest first, for one symbol', async () => {
    const bars = await source.bars('NSE:TCS', 'day', from, to);
    expect(bars.map((b) => [b.start.toISOString(), b.close])).toEqual([
      ['2026-12-14T18:30:00.000Z', 1.2],
      ['2026-12-15T18:30:00.000Z', 1.5],
    ]);
  });

  it('serves intraday bars by interval within [from, to)', async () => {
    expect(await source.bars('NSE:TCS', '5minute', from, to)).toHaveLength(75);
    expect(await source.bars('NSE:TCS', '15minute', from, to)).toHaveLength(25);
    const cut = new Date('2026-12-16T09:30:00.000+05:30');
    expect(await source.bars('NSE:TCS', '5minute', from, cut)).toHaveLength(3);
  });

  it('has no minute bars (repairs find nothing)', async () => {
    expect(await source.bars('NSE:TCS', 'minute', from, to)).toEqual([]);
    expect(await source.minuteBars()).toEqual([]);
  });
});
