import type { Pool } from 'pg';
import { loadSimDay } from './dbDayLoader';

const row = (id: string, instrument: string, second: string) => ({
  id,
  received_at: new Date(`2026-12-21T04:40:${second}.500Z`),
  exchange_timestamp: new Date(`2026-12-21T04:40:${second}.000Z`),
  instrument,
  instrument_token: instrument === 'NSE:TCS' ? '1' : '2',
  last_price: '161.35',
  market_data: {
    mode: 'ltp',
    tradable: true,
    quote: null,
    lastTradeTimestamp: null,
    openInterest: null,
    depth: null,
  },
});

describe('loadSimDay', () => {
  it('reads one instrument at a time and merges the ticks in time order', async () => {
    const asked: string[] = [];
    const stored: Record<string, unknown[]> = {
      'NSE:TCS': [
        row('2', 'NSE:TCS', '01'),
        { ...row('3', 'NSE:TCS', '02'), market_data: null },
        row('5', 'NSE:TCS', '03'),
      ],
      'NSE:NIFTY 50': [row('4', 'NSE:NIFTY 50', '02')],
    };
    const query = jest.fn(async (sql: string, params: unknown[]) => {
      if (!sql.includes('FROM market_ticks')) return { rows: [] };
      asked.push(String(params[0]));
      return { rows: stored[String(params[0])] };
    });
    const data = await loadSimDay({ query } as unknown as Pool, '2026-12-21', [
      'NSE:TCS',
    ]);
    expect(asked).toEqual(['NSE:NIFTY 50', 'NSE:TCS']);
    // The row without market data cannot be replayed.
    expect(
      [...data.ticks].map((t) => `${t.instrument} ${t.exchangeTimestamp}`),
    ).toEqual([
      'NSE:TCS 2026-12-21T04:40:01.000Z',
      'NSE:NIFTY 50 2026-12-21T04:40:02.000Z',
      'NSE:TCS 2026-12-21T04:40:03.000Z',
    ]);
  });

  it('rejects a date that is not YYYY-MM-DD', async () => {
    await expect(
      loadSimDay({ query: jest.fn() } as unknown as Pool, '21-12-2026', []),
    ).rejects.toThrow('Invalid date');
  });
});
