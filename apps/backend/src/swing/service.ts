import type { Clock } from '../clock/clock';
import { istDate, istMinutesOfDay, parseHhmm } from '../clock/ist';
import {
  advance,
  defaultSettings,
  openAccount,
  planMonth,
  type SwingSettings,
} from './account';
import {
  addDays,
  isLastSessionOfMonth,
  sameMonth,
  sessionsBetween,
  sessionsEndingAt,
} from './calendar';
import { buildSeries } from './history';
import type { DayRecord, MonthList, SwingSource, SwingStore } from './ports';
import { rankShares } from './ranking';
import type { AccountState, SymbolRename } from './types';

export interface SwingServiceDeps {
  clock: Clock;
  source: SwingSource;
  store: SwingStore;
  settings?: SwingSettings;
  progress?: (text: string) => void;
}

/** How many ranked shares are stored and shown with a list. */
const LISTED = 30;
/** Unplanned holidays that may shorten the price history. */
const MAX_CLOSED = 5;

/**
 * Runs the monthly swing rule on paper. It keeps no timers: each call catches
 * up every day since the last one from NSE's daily files. It knows no broker
 * and no Kite session, and shares no table or limit with intraday.
 */
export class SwingService {
  private readonly settings: SwingSettings;
  private renames?: SymbolRename[];

  constructor(private readonly deps: SwingServiceDeps) {
    this.settings = deps.settings ?? defaultSettings;
  }

  /** Downloads what is missing. Returns the newest session with prices. */
  async download(): Promise<string> {
    const { store, source, clock } = this.deps;
    const { cfg } = this.settings;
    const now = clock.now();
    const today = istDate(now);
    const to =
      istMinutesOfDay(now) >= parseHhmm(cfg.fileReadyAfter)
        ? today
        : addDays(today, -1);
    const state = await store.latestState();
    // The oldest day that may still need a ranking decides how far back to go.
    const pending = state?.date ?? cfg.startDate;
    const anchor = pending < to ? pending : to;
    const from = sessionsEndingAt(anchor, cfg.historySessions)[0];
    const loaded = await store.sessions(from, to);
    const missing = sessionsBetween(from, to).filter((d) => !loaded.has(d));
    const absent: string[] = [];
    let done = 0;
    const worker = async (): Promise<void> => {
      for (let d = missing.shift(); d; d = missing.shift()) {
        const file = await source.daily(d);
        if (file) {
          await store.saveDaily(file);
          loaded.set(d, true);
        } else absent.push(d);
        done += 1;
        if (done % 25 === 0) {
          this.deps.progress?.(`Downloaded ${done} days of NSE prices`);
        }
      }
    };
    await Promise.all(
      Array.from({ length: cfg.download.concurrency }, () => worker()),
    );
    const traded = [...loaded].filter(([, open]) => open).map(([d]) => d);
    const newest = traded.sort()[traded.length - 1];
    if (!newest) throw new Error('No NSE prices could be downloaded');
    for (const d of absent.sort()) {
      if (d < newest) {
        // A later day exists, so NSE was closed: an unplanned holiday.
        await store.saveClosed(d);
        this.deps.progress?.(`NSE has no prices for ${d}, treated as closed`);
      } else {
        this.deps.progress?.(`NSE has not published ${d} yet`);
      }
    }
    return newest;
  }

  /** The ranking after the close of `date`, for the given account. */
  async list(date: string, state: AccountState): Promise<MonthList> {
    const { store, source } = this.deps;
    const { cfg } = this.settings;
    const { days, etfs } = await store.history(date, cfg.historySessions);
    const last = days[days.length - 1];
    if (last?.date !== date) throw new Error(`No NSE prices for ${date}`);
    if (days.length < cfg.historySessions - MAX_CLOSED) {
      throw new Error(
        `Only ${days.length} days of prices before ${date}, ${cfg.historySessions} needed`,
      );
    }
    const renames = await this.loadRenames();
    const actions = await store.actions(days[0].date, date);
    const series = buildSeries(days, actions, renames, cfg);
    const ranking = rankShares(date, series, etfs, cfg.rule);
    const blocked = await source.surveillance(date);
    return {
      ranking,
      plan: planMonth(state, ranking, blocked, this.settings),
      shares: ranking.ranked
        .slice(0, LISTED)
        .map((r) => ({ ...r, surveillance: blocked.has(r.symbol) })),
    };
  }

  /** Brings the paper account up to `newest`. Returns the days it added. */
  async catchUp(newest: string): Promise<DayRecord[]> {
    const { store } = this.deps;
    const { cfg } = this.settings;
    let state = await store.latestState();
    const records: DayRecord[] = [];
    if (newest < cfg.startDate) return records;
    const loaded = await store.sessions(state?.date ?? cfg.startDate, newest);
    const todo = [...loaded]
      .filter(([d, traded]) => traded && (!state || d > state.date))
      .map(([d]) => d)
      .sort();
    for (const date of todo) {
      // The last session of a month can only be known afterwards when NSE
      // closed unexpectedly: then the list is made before the next open.
      if (state && !sameMonth(state.date, date) && !this.signalled(state)) {
        const late = await this.list(state.date, state);
        state = { ...state, plan: late.plan, lastSignal: state.date };
        await store.updateLatest(state, late);
        const previous = records[records.length - 1];
        if (previous) Object.assign(previous, { state, list: late });
      }
      const record = await this.session(state, date);
      if (isLastSessionOfMonth(date)) {
        record.list = await this.list(date, record.state);
        record.state = {
          ...record.state,
          plan: record.list.plan,
          lastSignal: date,
        };
      }
      await store.saveDay(record);
      records.push(record);
      state = record.state;
    }
    return records;
  }

  /** Allows buying again after the fall limit was reached. */
  async resume(): Promise<AccountState> {
    const state = await this.deps.store.latestState();
    if (!state) throw new Error('The paper account has not started yet');
    const resumed = { ...state, buyingPaused: false, peak: state.equity };
    await this.deps.store.updateLatest(resumed);
    return resumed;
  }

  private signalled(state: AccountState): boolean {
    return !!state.lastSignal && sameMonth(state.lastSignal, state.date);
  }

  private async session(
    state: AccountState | undefined,
    date: string,
  ): Promise<DayRecord> {
    const { store } = this.deps;
    const { cfg } = this.settings;
    const { bars } = await store.day(date);
    const byShare = new Map(bars.map((b) => [b.symbol, b]));
    const marketClose = byShare.get(cfg.rule.marketSymbol)?.close;
    if (!state) {
      return {
        state: openAccount(date, cfg.capital),
        closed: [],
        notes: [`Paper account opened with ₹${cfg.capital}`],
        marketClose,
      };
    }
    const oldest = state.holdings.reduce(
      (min, h) => (h.lastTraded < min ? h.lastTraded : min),
      state.date,
    );
    const day = {
      date,
      bars: byShare,
      actions: await store.actions(oldest, date),
      renames: await this.loadRenames(),
    };
    return { ...advance(state, day, this.settings), marketClose };
  }

  private async loadRenames(): Promise<SymbolRename[]> {
    this.renames = this.renames ?? (await this.deps.source.renames());
    return this.renames;
  }
}
