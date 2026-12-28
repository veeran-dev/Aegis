import type { Pool } from 'pg';
import { CandleStore, missingRanges } from './candleStore';

describe('missingRanges', () => {
  const wanted = { from: '2026-06-03', to: '2026-12-24' };

  it('asks for everything when nothing is stored', () => {
    expect(missingRanges(wanted, undefined)).toEqual([wanted]);
  });

  it('asks only for the days before and after what is stored', () => {
    expect(
      missingRanges(wanted, { from: '2026-09-01', to: '2026-12-23' }),
    ).toEqual([
      { from: '2026-06-03', to: '2026-08-31' },
      { from: '2026-12-24', to: '2026-12-24' },
    ]);
  });

  it('asks for nothing when all of it, or more, is stored', () => {
    expect(missingRanges(wanted, wanted)).toEqual([]);
    expect(
      missingRanges(wanted, { from: '2026-01-01', to: '2026-12-31' }),
    ).toEqual([]);
  });
});

describe('CandleStore.save', () => {
  const setup = (failOn?: string) => {
    const calls: Array<{ sql: string; values?: unknown[] }> = [];
    const release = jest.fn();
    const pool = {
      connect: async () => ({
        query: async (sql: string, values?: unknown[]) => {
          calls.push({ sql: sql.trim().split(/\s+/)[0], values });
          if (failOn && values?.includes(failOn)) throw new Error('lost');
        },
        release,
      }),
    } as unknown as Pool;
    return { store: new CandleStore(pool), calls, release };
  };
  const candles = {
    min: {
      '2026-12-24': [['09:15', 10, 12, 9, 11, 100.4] as const].map((b) => [
        ...b,
      ]),
    },
    daily: [['2026-12-24', 10, 12, 9, 11, 5_000]],
  } as unknown as Parameters<CandleStore['save']>[1];

  it('saves daily and minute candles of a stock in one transaction', async () => {
    const { store, calls, release } = setup();
    expect(await store.save('NSE:TCS', candles)).toBe(1);
    expect(calls.map((c) => c.sql)).toEqual([
      'BEGIN',
      'INSERT',
      'INSERT',
      'COMMIT',
    ]);
    expect(calls[2].values).toEqual([
      'NSE:TCS',
      '1m',
      ['2026-12-24T09:15:00+05:30'],
      [10],
      [12],
      [9],
      [11],
      [100],
    ]);
    expect(release).toHaveBeenCalled();
  });

  it('keeps nothing of a stock when saving fails half way', async () => {
    const { store, calls, release } = setup('1m');
    await expect(store.save('NSE:TCS', candles)).rejects.toThrow('lost');
    expect(calls[calls.length - 1].sql).toBe('ROLLBACK');
    expect(release).toHaveBeenCalled();
  });
});
