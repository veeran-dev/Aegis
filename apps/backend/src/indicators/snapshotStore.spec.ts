import { Pool } from 'pg';
import { snapshot5m } from '../../test/factories/signals';
import { PgSnapshotStore } from './snapshotStore';

describe('PgSnapshotStore', () => {
  it('passes ADX and readiness values in the matching SQL parameter slots', async () => {
    const pool = new Pool();
    const query = jest.spyOn(pool, 'query').mockImplementation(() => {
      throw new Error('query intercepted');
    });
    const store = new PgSnapshotStore(pool);

    await expect(
      store.upsert([
        snapshot5m('10:00', { adx14: 25.1234, ready: true, dirty: false }),
        snapshot5m('10:05', { adx14: Number.NaN, ready: false, dirty: true }),
      ]),
    ).rejects.toThrow('query intercepted');

    expect(query).toHaveBeenCalledWith(
      expect.stringMatching(
        /\$17::numeric\[\],\s*\$18::boolean\[\],\s*\$19::boolean\[\]/,
      ),
      expect.arrayContaining([
        [25.1234, null],
        [true, false],
        [false, true],
      ]),
    );
    query.mockRestore();
    await pool.end();
  });
});
