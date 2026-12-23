import type { RunTotals } from './compare';
import { combineDays, formatDailyMatrix } from './nightly';

const day = (fields: Partial<RunTotals>): RunTotals => ({
  days: 1,
  signals: 0,
  approved: 0,
  trades: 0,
  wins: 0,
  grossPnl: 0,
  charges: 0,
  netPnl: 0,
  totalR: 0,
  maxDrawdown: 0,
  ...fields,
});

describe('nightly scorecards', () => {
  it('adds days up and finds the worst drawdown across them, in date order', () => {
    const total = combineDays([
      {
        date: '2026-12-23',
        totals: day({ trades: 2, wins: 0, netPnl: -300, totalR: -1.5 }),
      },
      {
        date: '2026-12-22',
        totals: day({ trades: 1, wins: 1, netPnl: 200, totalR: 1 }),
      },
      {
        date: '2026-12-24',
        totals: day({ trades: 1, wins: 1, netPnl: 50, totalR: 0.25 }),
      },
    ]);
    expect(total).toMatchObject({
      days: 3,
      trades: 4,
      wins: 2,
      netPnl: -50,
      totalR: -0.25,
    });
    // +200, then -300 -> 100 below the peak of 200.
    expect(total.maxDrawdown).toBe(-300);
  });

  it('prints trades and net R per day, baseline first', () => {
    const text = formatDailyMatrix([
      {
        date: '2026-12-23',
        config: 'orb-lite',
        totals: day({ trades: 2, totalR: 1.4 }),
      },
      { date: '2026-12-23', config: 'baseline', totals: day({}) },
      {
        date: '2026-12-24',
        config: 'orb-lite',
        totals: day({ trades: 1, totalR: -1 }),
      },
    ]);
    const [header, first, second] = text.split('\n');
    expect(header.indexOf('baseline')).toBeLessThan(header.indexOf('orb-lite'));
    expect(first).toContain('0t +0.0R');
    expect(first).toContain('2t +1.4R');
    expect(second).toContain('-');
    expect(second).toContain('1t -1.0R');
  });
});

jest.mock('./compareRunner', () => ({
  compareRuleSets: jest.fn(
    async (
      _pool: unknown,
      sets: Array<{ label: string }>,
      options: { dates: string[] },
    ) => ({
      days: options.dates[0] === '2026-12-23' ? ['2026-12-23'] : [],
      problems: [],
      results: new Map(
        sets.map((s) => [
          s.label,
          [
            {
              date: '2026-12-23',
              symbols: 20,
              signals: s.label === 'baseline' ? 0 : 2,
              approved: s.label === 'baseline' ? 0 : 1,
              unfilled: 0,
              trades: [],
            },
          ],
        ]),
      ),
    }),
  ),
}));

import { runNightlyComparison } from './nightly';
import { loadAllRunConfigs } from './runConfigs';

describe('runNightlyComparison', () => {
  const pools = () => {
    const writes: unknown[][] = [];
    const writePool = {
      query: jest.fn(async (_sql: string, params: unknown[]) => {
        writes.push(params);
        return { rows: [] };
      }),
    };
    return { writes, writePool, readPool: { query: jest.fn() } };
  };

  it('replays the day for baseline and every config and stores one row each', async () => {
    const { writes, writePool, readPool } = pools();
    const configs = loadAllRunConfigs();
    const rows = await runNightlyComparison({
      readPool: readPool as never,
      writePool: writePool as never,
      date: '2026-12-23',
      configs,
    });
    expect(rows.map((r) => r.config)).toEqual([
      'baseline',
      ...configs.map((c) => c.name),
    ]);
    expect(writes).toHaveLength(configs.length + 1);
    expect(writes[0][0]).toBe('2026-12-23');
    expect(writes[0][1]).toBe('baseline');
    expect(JSON.parse(writes[1][3] as string)).toMatchObject({
      signals: 2,
      approved: 1,
    });
    expect(readPool.query).not.toHaveBeenCalled();
  });

  it('stores nothing when the day cannot be replayed', async () => {
    const { writes, writePool, readPool } = pools();
    const rows = await runNightlyComparison({
      readPool: readPool as never,
      writePool: writePool as never,
      date: '2026-12-17',
      configs: loadAllRunConfigs(),
    });
    expect(rows).toEqual([]);
    expect(writes).toEqual([]);
  });
});
