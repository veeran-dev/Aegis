import { PgSelectionStore } from './selectionStore';

describe('PgSelectionStore', () => {
  const store = (rows: unknown[]) =>
    new PgSelectionStore({ query: (async () => ({ rows })) as never }, 'paper');

  it('returns nothing when the day has no saved picks', async () => {
    await expect(store([]).load('2026-12-17')).resolves.toBeUndefined();
  });

  it('returns the picks in rank order and the latest stage', async () => {
    const saved = await store([
      { stage: 'PRE_OPEN', symbol: 'NSE:LT', selected: true, rank: 2 },
      { stage: 'PRE_OPEN', symbol: 'NSE:SBIN', selected: true, rank: 1 },
      { stage: 'PRE_OPEN', symbol: 'NSE:TCS', selected: false, rank: 3 },
    ]).load('2026-12-17');
    expect(saved).toEqual({
      stage: 'PRE_OPEN',
      selected: ['NSE:SBIN', 'NSE:LT'],
    });
  });
});
