import { PgExecutionStore } from './executionStore';

describe('PgExecutionStore', () => {
  it('loads persisted tag mappings by mode and waits for signal writes before reserving', async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    let flushed = false;
    const pool = {
      query: (async (sql: string, params: unknown[]) => {
        calls.push({ sql, params });
        if (sql.startsWith('SELECT')) {
          return { rows: [{ id: 'signal', short_id: '123456789abc' }] };
        }
        expect(flushed).toBe(true);
        return { rows: [{ id: 'signal' }] };
      }) as never,
    };
    const store = new PgExecutionStore(pool, 'paper', async () => {
      flushed = true;
    });

    await expect(store.loadTags()).resolves.toEqual([
      { signalId: 'signal', shortId: '123456789abc' },
    ]);
    await store.reserveTag('signal', '123456789abc');
    expect(calls[0].params).toEqual(['paper']);
    expect(calls[1].params).toEqual(['123456789abc', 'signal', 'paper']);
  });

  it('fails closed when the signal is missing or its stored tag differs', async () => {
    const store = new PgExecutionStore(
      { query: (async () => ({ rows: [] })) as never },
      'paper',
      async () => undefined,
    );
    await expect(store.reserveTag('missing', '123456789abc')).rejects.toThrow(
      'Could not reserve order tag',
    );
  });

  it('propagates database uniqueness errors rather than placing an order', async () => {
    const store = new PgExecutionStore(
      {
        query: (async () => {
          throw new Error('unique violation');
        }) as never,
      },
      'paper',
      async () => undefined,
    );
    await expect(store.reserveTag('signal', '123456789abc')).rejects.toThrow(
      'unique violation',
    );
  });

  it('restores the setup, so a practice trade keeps its exits after a restart', async () => {
    const row = {
      id: 'p1',
      signal_id: 's1',
      symbol: 'NSE:TCS',
      side: 'BUY',
      state: 'OPEN_FULL',
      quantity: 10,
      entry_price: '500',
      stop_loss: '496',
      t1: '504',
      t2: '508',
      realized_pnl: '0',
      opened_at: new Date(0),
    };
    const store = new PgExecutionStore(
      {
        query: (async () => ({
          rows: [
            { ...row, setup: 'PRACTICE_ORB' },
            { ...row, setup: null },
          ],
        })) as never,
      },
      'paper',
      async () => undefined,
    );

    const [practice, unknown] = await store.loadOpen();
    expect(practice.setup).toBe('PRACTICE_ORB');
    expect(unknown).not.toHaveProperty('setup');
  });
});
