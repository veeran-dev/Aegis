import type { Clock } from '../clock/clock';
import { swingConfig, type SwingConfig } from '../config/swing';
import { swingRiskConfig } from '../config/swingRisk';
import { openAccount } from './account';
import {
  isLastSessionOfMonth,
  isSession,
  nextSession,
  sessionsEndingAt,
} from './calendar';
import type { DayRecord, MonthList, SwingSource, SwingStore } from './ports';
import { formatAccount, formatDays, formatList } from './report';
import { SwingService } from './service';
import type { AccountState, DailyFile, SwingBar } from './types';

const cfg: SwingConfig = {
  ...swingConfig,
  historySessions: 40,
  rule: {
    ...swingConfig.rule,
    minHistorySessions: 30,
    turnoverSessions: 5,
    returnSessions: 20,
    volatilitySessions: 20,
    minVolatilitySessions: 10,
    marketAverageSessions: 10,
  },
} as never;

class MemoryStore implements SwingStore {
  files = new Map<string, DailyFile>();
  closed = new Set<string>();
  records: DayRecord[] = [];
  lists: MonthList[] = [];
  async sessions(from: string, to: string) {
    const all = new Map<string, boolean>();
    for (const d of this.files.keys()) all.set(d, true);
    for (const d of this.closed) all.set(d, false);
    return new Map([...all].filter(([d]) => d >= from && d <= to));
  }
  async saveDaily(file: DailyFile) {
    this.files.set(file.date, file);
  }
  async saveClosed(date: string) {
    this.closed.add(date);
  }
  async history(to: string, count: number) {
    const days = [...this.files.values()]
      .filter((f) => f.date <= to)
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(-count);
    return { days, etfs: new Set(days.flatMap((d) => d.etfs)) };
  }
  async day(date: string) {
    return { date, bars: this.files.get(date)?.bars ?? [] };
  }
  async actions() {
    return [];
  }
  async latestState(): Promise<AccountState | undefined> {
    return this.records[this.records.length - 1]?.state;
  }
  async saveDay(record: DayRecord) {
    this.records.push(record);
    if (record.list) this.lists.push(record.list);
  }
  async updateLatest(state: AccountState, list?: MonthList) {
    this.records[this.records.length - 1].state = state;
    if (list) this.lists.push(list);
  }
}

const dayNumber = (date: string) => Date.parse(date) / 86_400_000;
const bars = (date: string): SwingBar[] =>
  ['NIFTYBEES', ...Array.from({ length: 25 }, (_, i) => `S${i}`)].map(
    (symbol, i) => {
      const n = dayNumber(date) - dayNumber('2026-10-01');
      const close = 100 * (1 + 0.0004 * (30 - i)) ** n * (n % 2 ? 1.01 : 1);
      return {
        symbol,
        open: close,
        high: close * 1.01,
        low: close * 0.99,
        close,
        turnover: 1e8,
      };
    },
  );

function setup(missing: string[] = []) {
  const store = new MemoryStore();
  const asked: string[] = [];
  const source: SwingSource = {
    daily: async (date) => {
      asked.push(date);
      return missing.includes(date)
        ? undefined
        : { date, bars: bars(date), etfs: ['NIFTYBEES'], actions: [] };
    },
    renames: async () => [],
    surveillance: async () => new Set(['S0']),
  };
  const run = async (now: string) => {
    const clock = { now: () => new Date(now) } as Clock;
    const service = new SwingService({
      clock,
      source,
      store,
      settings: { cfg, risk: swingRiskConfig },
    });
    const newest = await service.download();
    return { newest, records: await service.catchUp(newest), service };
  };
  return { store, asked, run };
}

describe('calendar', () => {
  it('knows weekends, holidays and special sessions', () => {
    expect(isSession('2026-12-25')).toBe(false);
    expect(isSession('2026-02-01')).toBe(true);
    expect(nextSession('2026-12-24')).toBe('2026-12-28');
    expect(nextSession('2026-12-31')).toBe('2027-01-01');
  });
  it('finds the last session of a month', () => {
    expect(isLastSessionOfMonth('2026-12-31')).toBe(true);
    expect(isLastSessionOfMonth('2026-12-30')).toBe(false);
    expect(isLastSessionOfMonth('2027-01-29')).toBe(true);
    // 29 October 2027 is a holiday.
    expect(isLastSessionOfMonth('2027-10-28')).toBe(true);
  });
  it('stops when the holiday list has ended', () => {
    expect(() => isSession('2028-01-03')).toThrow('holiday list');
    expect(isLastSessionOfMonth('2027-12-31')).toBe(true);
  });
  it('covers every look-back of the rule', () => {
    const { rule } = swingConfig;
    expect(swingConfig.historySessions).toBeGreaterThan(
      Math.max(
        rule.minHistorySessions,
        rule.returnSessions + rule.skipSessions,
      ),
    );
    expect(sessionsEndingAt('2026-12-31', 3)).toEqual([
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
    ]);
  });
});

describe('SwingService', () => {
  it('waits for the start date, lists on 31 December, buys on 1 January', async () => {
    const { store, run } = setup();
    expect((await run('2026-12-28T19:00:00+05:30')).records).toEqual([]);
    const first = await run('2026-12-31T19:00:00+05:30');
    expect(first.records).toHaveLength(1);
    expect(store.lists[0].plan.buys).toHaveLength(10);
    expect(store.lists[0].plan.buys).not.toContain('S0');
    const second = await run('2027-01-01T19:00:00+05:30');
    expect(second.records[0].state.holdings).toHaveLength(10);
    expect(second.records[0].state.plan).toBeUndefined();
  });

  it('does not expect the file before the evening', async () => {
    const { asked, run } = setup();
    expect((await run('2026-12-31T15:45:00+05:30')).newest).toBe('2026-12-30');
    expect(asked).not.toContain('2026-12-31');
  });

  it('gives the same account when run daily or once after weeks', async () => {
    const daily = setup();
    const days = ['2026-12-31', '2027-01-01', '2027-01-04', '2027-01-29'];
    for (const d of days) await daily.run(`${d}T20:00:00+05:30`);
    await daily.run('2027-02-05T20:00:00+05:30');
    const once = setup();
    await once.run('2027-02-05T20:00:00+05:30');
    expect(once.store.records).toEqual(daily.store.records);
    expect(once.store.lists).toHaveLength(2);
  });

  it('refuses to rank on a short price history', async () => {
    const { store, run } = setup();
    const { newest, service } = await run('2026-12-28T20:00:00+05:30');
    for (const d of [...store.files.keys()].slice(0, 10)) store.files.delete(d);
    const state = openAccount(newest, 200_000);
    await expect(service.list(newest, state)).rejects.toThrow('40 needed');
  });

  it('a second run on the same day changes nothing', async () => {
    const { store, run } = setup();
    await run('2027-01-05T20:00:00+05:30');
    const before = JSON.stringify(store.records);
    expect((await run('2027-01-05T21:00:00+05:30')).records).toEqual([]);
    expect(JSON.stringify(store.records)).toBe(before);
  });

  it('treats a missing file as a holiday only when a later one exists', async () => {
    const { store, run } = setup(['2026-12-30', '2026-12-31']);
    expect((await run('2026-12-31T20:00:00+05:30')).newest).toBe('2026-12-29');
    expect([...store.closed]).toEqual([]);
    await run('2027-01-01T20:00:00+05:30');
    expect([...store.closed]).toEqual(['2026-12-30', '2026-12-31']);
  });

  it('still makes the list when the last day of a month was an unplanned holiday', async () => {
    const { store, run } = setup(['2027-01-29']);
    await run('2027-02-01T20:00:00+05:30');
    expect(store.lists.map((l) => l.ranking.date)).toEqual([
      '2026-12-31',
      '2027-01-28',
    ]);
  });

  it('allows buying again only on request', async () => {
    const { store, run } = setup();
    const { service } = await run('2027-01-05T20:00:00+05:30');
    const last = store.records[store.records.length - 1];
    last.state = { ...last.state, buyingPaused: true, peak: 999_999 };
    const resumed = await service.resume();
    expect(resumed).toMatchObject({
      buyingPaused: false,
      peak: resumed.equity,
    });
  });

  it('prints the list, the days and the account', async () => {
    const { store, run } = setup();
    const { records } = await run('2027-01-01T20:00:00+05:30');
    const list = formatList(store.lists[0], cfg);
    expect(list).toContain('strong, shares allowed');
    expect(list).toMatch(/S0 .*skip, on ASM\/GSM list/);
    expect(formatDays(records)).toContain('BOUGHT');
    const text = formatAccount(
      records[1].state,
      { capital: 200_000, marketClose: 100 },
      110,
    );
    expect(text).toContain('Nifty ETF over the same days: +10.0%');
  });
});
