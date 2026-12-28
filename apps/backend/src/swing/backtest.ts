import { swingConfig, type SwingConfig } from '../config/swing';
import type { SwingSettings } from './account';
import { addDays, isSession } from './calendar';
import type { DayBars } from './history';
import type { DayRecord, MonthList, SwingSource, SwingStore } from './ports';
import type {
  AccountState,
  ClosedTrade,
  DailyFile,
  Holding,
  RankedShare,
} from './types';

/**
 * Store of a test run. Prices come from the database (and missing ones are
 * saved there); the account lives in memory, so the real paper account cannot
 * be read or changed.
 */
export class BacktestStore implements SwingStore {
  readonly records: DayRecord[] = [];
  private readonly loaded = new Map<string, DayBars>();
  private readonly etfs = new Set<string>();

  constructor(
    private readonly prices: Pick<
      SwingStore,
      'sessions' | 'saveDaily' | 'saveClosed' | 'history' | 'actions'
    >,
  ) {}

  sessions(from: string, to: string): Promise<Map<string, boolean>> {
    return this.prices.sessions(from, to);
  }

  saveDaily(file: DailyFile): Promise<void> {
    return this.prices.saveDaily(file);
  }

  saveClosed(date: string): Promise<void> {
    return this.prices.saveClosed(date);
  }

  actions(from: string, to: string) {
    return this.prices.actions(from, to);
  }

  /** Days are kept between months, so each one is read only once. */
  async history(
    to: string,
    count: number,
  ): Promise<{ days: DayBars[]; etfs: Set<string> }> {
    if (this.loaded.size === 0) {
      const first = await this.prices.history(to, count);
      for (const day of first.days) this.loaded.set(day.date, day);
      for (const etf of first.etfs) this.etfs.add(etf);
    }
    const dates = [...this.loaded.keys()].filter((d) => d <= to).sort();
    for (const old of dates.slice(0, -count)) this.loaded.delete(old);
    return {
      days: dates.slice(-count).map((d) => this.loaded.get(d) as DayBars),
      etfs: new Set(this.etfs),
    };
  }

  async day(date: string): Promise<DayBars> {
    const known = this.loaded.get(date);
    if (known) return known;
    const { days, etfs } = await this.prices.history(date, 1);
    const day = days[0]?.date === date ? days[0] : { date, bars: [] };
    // Before the first ranking the whole history is still to be read.
    if (this.loaded.size > 0) {
      this.loaded.set(date, day);
      for (const etf of etfs) this.etfs.add(etf);
    }
    return day;
  }

  async latestState(): Promise<AccountState | undefined> {
    return this.records[this.records.length - 1]?.state;
  }

  async saveDay(record: DayRecord): Promise<void> {
    this.records.push(record);
  }

  async updateLatest(state: AccountState, list?: MonthList): Promise<void> {
    const last = this.records[this.records.length - 1];
    last.state = state;
    if (list) last.list = list;
  }
}

/** NSE's source, with an empty ASM/GSM list for dates that have no file. */
export function sourceForTest(
  source: SwingSource,
  surveillanceFrom: string = swingConfig.test.surveillanceFrom,
): SwingSource {
  return {
    daily: (date) => source.daily(date),
    renames: () => source.renames(),
    surveillance: async (date) =>
      date < surveillanceFrom ? new Set() : source.surveillance(date),
  };
}

/**
 * Settings that start the account at the close before the first tested month,
 * so that its first shares are bought at that month's first open.
 */
export function testSettings(
  month: string,
  cfg: SwingConfig = swingConfig,
): SwingConfig {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    throw new Error(`"${month}" is not a month such as 2025-01`);
  }
  if (month < cfg.test.earliestFrom) {
    throw new Error(
      `The earliest month is ${cfg.test.earliestFrom}: older NSE files were not checked`,
    );
  }
  let startDate = addDays(`${month}-01`, -1);
  while (!isSession(startDate)) startDate = addDays(startDate, -1);
  return { ...cfg, startDate };
}

export interface PeriodResult {
  period: string;
  /** Change of the account and of NIFTYBEES, e.g. 0.05 = +5%. */
  account: number;
  market: number;
  bought: number;
  sold: number;
  charges: number;
  /** Shares held at the end. */
  held: number;
  equity: number;
}

const marketOf = (r: DayRecord): number => {
  if (!r.marketClose) throw new Error(`No NIFTYBEES price on ${r.state.date}`);
  return r.marketClose;
};

/** Results per month ("2025-01") or year ("2025"), from the opening record on. */
export function byPeriod(
  records: readonly DayRecord[],
  length: 4 | 7,
): PeriodResult[] {
  const results: PeriodResult[] = [];
  let base = records[0];
  for (let from = 1; from < records.length; ) {
    const period = records[from].state.date.slice(0, length);
    let to = from;
    while (records[to + 1]?.state.date.startsWith(period)) to += 1;
    const days = records.slice(from, to + 1);
    const end = records[to];
    results.push({
      period,
      account: end.state.equity / base.state.equity - 1,
      market: marketOf(end) / marketOf(base) - 1,
      bought: days.reduce(
        (n, { state, closed }) =>
          n +
          [...state.holdings, ...closed].filter(
            (h) => h.entryDate === state.date,
          ).length,
        0,
      ),
      sold: days.reduce((n, d) => n + d.closed.length, 0),
      charges: end.state.chargesPaid - base.state.chargesPaid,
      held: end.state.holdings.length,
      equity: end.state.equity,
    });
    base = end;
    from = to + 1;
  }
  return results;
}

/** Largest fall from an earlier high, as a negative fraction. */
export function worstFall(values: readonly number[]): number {
  let peak = -Infinity;
  let worst = 0;
  for (const v of values) {
    peak = Math.max(peak, v);
    worst = Math.min(worst, v / peak - 1);
  }
  return worst;
}

export interface TestSummary {
  from: string;
  to: string;
  start: number;
  end: number;
  account: number;
  market: number;
  accountFall: number;
  marketFall: number;
  trades: ClosedTrade[];
  charges: number;
  monthsAhead: number;
  months: number;
  pausedOn?: string;
}

export function summarize(records: readonly DayRecord[]): TestSummary {
  const first = records[0];
  const last = records[records.length - 1];
  const months = byPeriod(records, 7);
  return {
    from: first.state.date,
    to: last.state.date,
    start: first.state.equity,
    end: last.state.equity,
    account: last.state.equity / first.state.equity - 1,
    market: marketOf(last) / marketOf(first) - 1,
    accountFall: worstFall(records.map((r) => r.state.equity)),
    marketFall: worstFall(records.map(marketOf)),
    trades: records.flatMap((r) => r.closed),
    charges: last.state.chargesPaid,
    monthsAhead: months.filter((m) => m.account > m.market).length,
    months: months.length,
    pausedOn: records.find((r) => r.state.buyingPaused)?.state.date,
  };
}

/**
 * Shares that ranked high enough for a free place in a month-end list but were
 * not bought: on the ASM or GSM list, or one share costs more than a place.
 */
export function passedOver(record: DayRecord): RankedShare[] {
  const { list, state } = record;
  if (!list) return [];
  const { buys } = list.plan;
  const { ranked } = list.ranking;
  const lastBuy = ranked.find((r) => r.symbol === buys[buys.length - 1]);
  if (!lastBuy) return [];
  const taken = new Set([...buys, ...state.holdings.map((h) => h.symbol)]);
  return ranked.filter((r) => r.rank < lastBuy.rank && !taken.has(r.symbol));
}

/** One line of the final table. Undefined: does not apply to this line. */
export interface ResultRow {
  label: string;
  days?: number;
  signals?: number;
  approved?: number;
  trades: number;
  wins: number;
  gross: number;
  charges: number;
  net: number;
  netR?: number;
  maxDrawdown?: number;
}

interface Outcome {
  net: number;
  charges: number;
  /** Rupees at risk when bought: the distance to the emergency stop. */
  risk: number;
}

/** Profit or loss of a share still held, at its last price. */
export const openResult = (h: Holding): number =>
  h.quantity * h.lastPrice + h.extraCash - h.cost - h.buyCharges;

const sum = (values: readonly number[]): number =>
  values.reduce((total, v) => total + v, 0);

/** Largest fall in rupees from an earlier high, at daily closing prices. */
function worstFallInRupees(values: readonly number[]): number {
  let peak = -Infinity;
  let worst = 0;
  for (const v of values) {
    peak = Math.max(peak, v);
    worst = Math.min(worst, v - peak);
  }
  return worst;
}

/** The final table: the same columns as the intraday comparison. */
export function resultRows(
  records: readonly DayRecord[],
  { risk }: Pick<SwingSettings, 'risk'>,
): ResultRow[] {
  const first = records[0];
  const last = records[records.length - 1];
  const sold: Outcome[] = records
    .flatMap((r) => r.closed)
    .map((t) => ({
      net: t.netPnl,
      charges: t.charges,
      risk: t.quantity * t.entryPrice * risk.emergencyStopPct,
    }));
  const held: Outcome[] = last.state.holdings.map((h) => ({
    net: openResult(h),
    charges: h.buyCharges,
    risk: h.cost * risk.emergencyStopPct,
  }));
  const row = (label: string, list: readonly Outcome[]): ResultRow => ({
    label,
    trades: list.length,
    wins: list.filter((o) => o.net > 0).length,
    gross: sum(list.map((o) => o.net + o.charges)),
    charges: sum(list.map((o) => o.charges)),
    net: sum(list.map((o) => o.net)),
    netR: sum(list.map((o) => o.net / o.risk)),
  });
  const days = records.length - 1;
  const approved = sum(records.map((r) => r.list?.plan.buys.length ?? 0));
  const passed = sum(records.map((r) => passedOver(r).length));
  const { equity } = first.state;
  const market = records.map((r) => (equity * marketOf(r)) / marketOf(first));
  const marketNet = market[market.length - 1] - equity;
  return [
    {
      ...row('swing monthly', [...sold, ...held]),
      days,
      signals: approved + passed,
      approved,
      maxDrawdown: worstFallInRupees(records.map((r) => r.state.equity)),
    },
    row('  sold', sold),
    row('  still held at the end', held),
    {
      label: 'NIFTYBEES, bought and held',
      days,
      trades: 1,
      wins: marketNet > 0 ? 1 : 0,
      gross: marketNet,
      charges: 0,
      net: marketNet,
      maxDrawdown: worstFallInRupees(market),
    },
  ];
}
