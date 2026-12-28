import { swingConfig } from '../config/swing';
import { swingRiskConfig } from '../config/swingRisk';
import { openAccount } from './account';
import {
  BacktestStore,
  byPeriod,
  passedOver,
  resultRows,
  sourceForTest,
  summarize,
  testSettings,
  worstFall,
} from './backtest';
import type { DayRecord, MonthList, SwingSource } from './ports';
import { formatDecision, formatResultRows, formatSummary } from './report';
import type { ClosedTrade, Holding } from './types';

const holding = (over: Partial<Holding> = {}): Holding => ({
  symbol: 'AAA',
  quantity: 10,
  entryDate: '2025-01-01',
  entryPrice: 1000,
  stop: 800,
  cost: 10_000,
  buyCharges: 12,
  extraCash: 0,
  lastPrice: 1100,
  lastTraded: '2025-02-03',
  untradedSessions: 0,
  ...over,
});
const trade: ClosedTrade = {
  symbol: 'BBB',
  quantity: 5,
  entryDate: '2025-01-01',
  entryPrice: 2000,
  exitDate: '2025-01-31',
  exitPrice: 1600,
  reason: 'STOP',
  charges: 40,
  netPnl: -2040,
};
const day = (
  date: string,
  equity: number,
  marketClose: number,
  over: Partial<DayRecord> = {},
  holdings: Holding[] = [],
): DayRecord => ({
  state: { ...openAccount(date, 200_000), equity, holdings },
  marketClose,
  notes: [],
  closed: [],
  ...over,
});
const ranked = ['X1', 'AAA', 'X2', 'BBB', 'X3'].map((symbol, i) => ({
  symbol,
  rank: i + 1,
  score: 5 - i,
  strength: 0.5,
  close: 100,
}));
const list = (date: string, buys: string[]): MonthList => ({
  ranking: {
    date,
    market: { close: 110, average: 100, strong: true },
    ranked,
  },
  shares: [],
  plan: { signalDate: date, sells: [], buys },
});
const bought = holding();
const records = [
  day('2024-12-31', 200_000, 100, { list: list('2024-12-31', ['AAA', 'BBB']) }),
  day('2025-01-01', 201_000, 101, {}, [bought, holding({ symbol: 'BBB' })]),
  day('2025-01-31', 197_948, 90, { closed: [trade] }, [bought]),
  day('2025-02-03', 198_948, 105, {}, [bought]),
];

describe('swing test over past months', () => {
  it('starts at the close before the first month', () => {
    expect(testSettings('2025-01').startDate).toBe('2024-12-31');
    // 30 and 31 March 2024 were a weekend, 29 March Good Friday.
    expect(testSettings('2024-04').startDate).toBe('2024-03-28');
    expect(swingConfig.startDate).toBe('2026-12-31');
    expect(() => testSettings('2025-13')).toThrow('not a month');
    expect(() => testSettings('2019-01')).toThrow('earliest month');
  });

  it('keeps the account in memory and only passes prices on', async () => {
    const prices = {
      sessions: jest.fn(async () => new Map()),
      saveDaily: jest.fn(async () => undefined),
      saveClosed: jest.fn(async () => undefined),
      actions: jest.fn(async () => []),
      history: jest.fn(async (to: string, count: number) => ({
        days: (count === 1
          ? [to]
          : ['2025-01-01', '2025-01-02', '2025-01-03']
        ).map((date) => ({ date, bars: [] })),
        etfs: new Set<string>(),
      })),
      latestState: jest.fn(),
      saveDay: jest.fn(),
      updateLatest: jest.fn(),
    };
    const store = new BacktestStore(prices);
    expect(await store.latestState()).toBeUndefined();
    await store.saveDay(records[0]);
    await store.updateLatest(records[0].state);
    expect(await store.latestState()).toBe(records[0].state);
    expect(prices.latestState).not.toHaveBeenCalled();
    expect(prices.saveDay).not.toHaveBeenCalled();
    expect(prices.updateLatest).not.toHaveBeenCalled();

    await store.history('2025-01-03', 3);
    await store.day('2025-01-06');
    await store.day('2025-01-06');
    const later = await store.history('2025-01-06', 3);
    expect(later.days.map((d) => d.date)).toEqual([
      '2025-01-02',
      '2025-01-03',
      '2025-01-06',
    ]);
    expect(prices.history).toHaveBeenCalledTimes(2);
  });

  it('has no ASM/GSM list before NSE published one, but passes errors on', async () => {
    const source = sourceForTest({
      surveillance: async () => {
        throw new Error('NSE did not answer');
      },
    } as unknown as SwingSource);
    expect((await source.surveillance('2024-11-29')).size).toBe(0);
    await expect(source.surveillance('2024-12-31')).rejects.toThrow('answer');
  });

  it('counts signals, approved, trades, charges, net and R', () => {
    expect(passedOver(records[0]).map((s) => s.symbol)).toEqual(['X1', 'X2']);
    const [all, sold, held, nifty] = resultRows(records, {
      risk: swingRiskConfig,
    });
    expect(all).toMatchObject({
      days: 3,
      signals: 4,
      approved: 2,
      trades: 2,
      wins: 1,
      gross: -1000,
      charges: 52,
      net: -1052,
      maxDrawdown: -3052,
    });
    // Net of all trades is the change of the account.
    expect(all.net).toBe(198_948 - 200_000);
    expect(sold.netR).toBeCloseTo(-1.02);
    expect(held).toMatchObject({ trades: 1, net: 988 });
    expect(held.netR).toBeCloseTo(0.494);
    expect(nifty.net).toBeCloseTo(10_000);
    expect(nifty.maxDrawdown).toBeCloseTo(-22_000);
    const text = formatResultRows([all, nifty]).split('\n');
    expect(text[0].split(/\s{2,}/)).toEqual([
      'run',
      'days',
      'signals',
      'approved',
      'trades',
      'win%',
      'gross ₹',
      'charges ₹',
      'net ₹',
      'net R',
      'max DD ₹',
    ]);
    expect(text[2]).toMatch(/ - +- +1 +100 .* - +-22000\.00$/);
  });

  it('groups by month and year', () => {
    const months = byPeriod(records, 7);
    expect(months.map((m) => [m.period, m.bought, m.sold, m.held])).toEqual([
      // BBB was sold in the month it was bought: counted once.
      ['2025-01', 2, 1, 1],
      ['2025-02', 0, 0, 1],
    ]);
    expect(months[0].market).toBeCloseTo(-0.1);
    expect(byPeriod(records, 4)).toHaveLength(1);
    expect(worstFall([100, 120, 90, 130])).toBeCloseTo(-0.25);
    expect(formatSummary(summarize(records))).toContain('1 emergency stop');
  });

  it('says why a share was not bought and when no list exists', () => {
    const text = formatDecision(records[0], '2025-01-01');
    expect(text).toContain('buy AAA, BBB');
    expect(text).toContain('costs too much): X1, X2');
    expect(text).toContain('no ASM/GSM list');
    expect(formatDecision(records[0], '2024-12-06')).not.toContain('no ASM');
  });
});
