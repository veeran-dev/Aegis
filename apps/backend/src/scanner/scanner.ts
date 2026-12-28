import type { Bus } from '../bus/bus';
import type { Cancel, Clock } from '../clock/clock';
import { istDate, istDayStart, parseHhmm } from '../clock/ist';
import type { RulesConfig } from '../config/rules';
import { scannerConfig, type ScannerConfig } from '../config/scanner';
import type { AppLogger } from '../logger/appLogger';
import type { DailyCandleStore } from '../market-data/candleRepository';
import { sessionFor } from '../market-data/sessionBuckets';
import { ratesFor } from '../shared/charges';
import { minimumMove } from '../shared/tradeCost';
import type { DailyCandle } from '../types/candle';
import type { AlertLevel } from '../types/core';
import type {
  FundamentalTier,
  ScanStage,
  WatchlistSelection,
} from '../types/scanner';
import type {
  CorporateActionSource,
  FundamentalGate,
  NewsScores,
  PreOpenQuote,
  PreOpenSource,
} from './ports';
import { buildCandidate, mostTraded, selectWatchlist } from './rank';

const MINUTE_MS = 60_000;

export interface ScannerDeps {
  clock: Clock;
  bus: Bus;
  daily: Pick<DailyCandleStore, 'readDaily'>;
  news: NewsScores;
  /** Hand-maintained sectors (data-ref/sectors.json); they win over the universe's. */
  sectors: Readonly<Record<string, string>>;
  /** Business groups (data-ref/groups.json) for the per-group cap. */
  groups?: Readonly<Record<string, string>>;
  restricted: readonly string[];
  preOpen?: PreOpenSource;
  fundamentals?: FundamentalGate;
  /** Price step of a stock; undefined when the instrument list is missing. */
  tickSize?: (symbol: string) => number | undefined;
  corporateActions?: CorporateActionSource;
  /** Matches a company name to a stock of the universe. */
  symbolForCompany?: (companyName: string) => string | undefined;
  logger: AppLogger;
  alert: (level: AlertLevel, message: string) => void;
  config?: ScannerConfig;
  /** rules.ts `dailyMovers`; applied only while enabled. */
  dailyMovers?: RulesConfig['dailyMovers'];
}

/**
 * Ranks a universe of stocks and picks today's to trade.
 *
 * PRE_MARKET: previous-day activity, average range, news and hard filters.
 * PRE_OPEN (09:12): the same plus the pre-open gap and order imbalance.
 * Each run emits `watchlist.selected`. The trading system decides when to
 * run each stage and what to do with the picks. Never throws.
 */
export class Scanner {
  private readonly config: ScannerConfig;
  private timer?: Cancel;
  private latest?: WatchlistSelection;

  constructor(private readonly deps: ScannerDeps) {
    this.config = deps.config ?? scannerConfig;
  }

  get enabled(): boolean {
    return this.config.enabled;
  }

  get selection(): WatchlistSelection | undefined {
    return this.latest;
  }

  /** The pre-open time today (09:12 by default). */
  preOpenAt(now: Date = this.deps.clock.now()): Date {
    return new Date(
      istDayStart(now).getTime() + parseHhmm(this.config.preOpenAt) * MINUTE_MS,
    );
  }

  /** Whether the pre-open stage is still ahead today. */
  isBeforePreOpen(now: Date = this.deps.clock.now()): boolean {
    return now.getTime() < this.preOpenAt(now).getTime();
  }

  /** Runs `fn` at the pre-open time today; replaces any pending run. */
  schedulePreOpen(fn: () => void): void {
    this.stop();
    const now = this.deps.clock.now();
    const delay = this.preOpenAt(now).getTime() - now.getTime();
    if (delay < 0) return;
    this.timer = this.deps.clock.after(delay, () => {
      this.timer = undefined;
      fn();
    });
  }

  /** Whether today's session has already closed. */
  isAfterClose(now: Date = this.deps.clock.now()): boolean {
    return now.getTime() >= sessionFor(now).close.getTime();
  }

  stop(): void {
    this.timer?.();
    this.timer = undefined;
  }

  /** Forgets the day's selection (start of a new day). */
  reset(): void {
    this.stop();
    this.latest = undefined;
  }

  /** With `widerPool` on, only the most-traded stocks; otherwise all of them. */
  async pool(symbols: readonly string[]): Promise<string[]> {
    const { enabled, stocks, turnoverDays } = this.config.widerPool;
    if (!enabled) return [...symbols];
    const today = istDate(this.deps.clock.now());
    const measured = [];
    for (const symbol of symbols) {
      measured.push({
        symbol,
        daily: await this.daily(symbol, today, turnoverDays),
      });
    }
    const kept = mostTraded(measured, stocks, turnoverDays);
    this.deps.logger.info('Most-traded stocks kept for the scan', {
      searched: symbols.length,
      kept: kept.length,
    });
    return kept;
  }

  /** Runs one stage and emits the selection. */
  async run(
    stage: ScanStage,
    universe: {
      symbols: readonly string[];
      sectors?: Readonly<Record<string, string>>;
    },
  ): Promise<WatchlistSelection | undefined> {
    try {
      const now = this.deps.clock.now();
      const tradeDate = istDate(now);
      const quotes =
        stage === 'PRE_OPEN'
          ? await this.quotes(universe.symbols)
          : ({} as Record<string, PreOpenQuote>);
      const movers = this.deps.dailyMovers?.enabled
        ? this.deps.dailyMovers
        : undefined;
      const limit = Math.max(
        this.config.volumeLookbackDays,
        this.config.rangeLookbackDays,
        ...(movers ? [movers.days] : []),
      );

      const exToday = await this.exDatesToday(tradeDate);
      const move = minimumMove(ratesFor(tradeDate));

      this.warnUnknownSectorNames(universe.sectors);
      const candidates = [];
      for (const symbol of universe.symbols) {
        const daily = await this.daily(symbol, tradeDate, limit);
        const sector = this.deps.sectors[symbol] ?? universe.sectors?.[symbol];
        const group = this.deps.groups?.[symbol];
        const tickSize = this.deps.tickSize?.(symbol);
        const corporateAction = exToday.get(symbol);
        candidates.push(
          buildCandidate(
            {
              symbol,
              daily,
              ...(quotes[symbol] ? { preOpen: quotes[symbol] } : {}),
              newsScore: this.deps.news.effectiveScore(symbol, now),
              ...(sector ? { sector } : {}),
              ...(group ? { group } : {}),
              restricted: this.deps.restricted.includes(symbol),
              fundamentalTier: await this.tier(symbol),
              minimumMove: move,
              ...(movers ? { dailyMovers: movers } : {}),
              ...(tickSize !== undefined ? { tickSize } : {}),
              ...(corporateAction ? { corporateAction } : {}),
            },
            this.config,
          ),
        );
      }
      const { selected, candidates: ranked } = selectWatchlist(
        candidates,
        this.config,
      );
      const selection: WatchlistSelection = {
        tradeDate,
        stage,
        decidedAt: now,
        selected,
        candidates: ranked,
      };
      this.latest = selection;
      this.deps.logger.info('Watchlist selected', {
        tradeDate,
        stage,
        selected,
        excluded: ranked
          .filter((c) => c.excludedReason)
          .map((c) => `${c.symbol}: ${c.excludedReason}`),
      });
      if (selected.length === 0) {
        const message = `Scanner (${stage}) selected no stocks; no new trades today unless a later stage selects some`;
        this.deps.logger.warn(message);
        this.deps.alert('warn', message);
      }
      this.deps.bus.emit('watchlist.selected', selection);
      return selection;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.deps.logger.error('Scanner stage failed', { stage, reason });
      this.deps.alert('error', `Scanner ${stage} failed (${reason})`);
      return undefined;
    }
  }

  /**
   * sectors.json overrides the universe's sectors per stock. A name the
   * universe never uses (e.g. "BANK" next to "FINANCIAL SERVICES") splits one
   * sector into two, so the per-sector cap lets in twice as many.
   */
  private warnUnknownSectorNames(
    universeSectors: Readonly<Record<string, string>> | undefined,
  ): void {
    const known = new Set(Object.values(universeSectors ?? {}));
    if (known.size === 0) return;
    const unknown = [
      ...new Set(
        Object.values(this.deps.sectors).filter((name) => !known.has(name)),
      ),
    ].sort();
    if (unknown.length === 0) return;
    const message =
      `sectors.json uses sector names the universe file does not: ${unknown.join(
        ', ',
      )}; ` + 'the per-sector cap counts them as separate sectors';
    this.deps.logger.warn(message);
    this.deps.alert('warn', message);
  }

  /**
   * Stocks whose split, bonus or similar takes effect today: their levels and
   * price step are unreliable. Without the feed the scan goes on, with a warning.
   */
  private async exDatesToday(tradeDate: string): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    const { corporateActions, symbolForCompany } = this.deps;
    if (!corporateActions || !symbolForCompany) return found;
    try {
      const { purposes } = this.config.corporateActions;
      for (const action of await corporateActions.fetch()) {
        const purpose = action.purpose.toLowerCase();
        if (action.exDate !== tradeDate) continue;
        if (!purposes.some((p) => purpose.includes(p))) continue;
        const symbol = symbolForCompany(action.companyName);
        if (symbol) found.set(symbol, action.purpose);
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const message = `Split and bonus days not checked today: ${reason}`;
      this.deps.logger.warn(message);
      this.deps.alert('warn', message);
    }
    return found;
  }

  private async quotes(
    symbols: readonly string[],
  ): Promise<Record<string, PreOpenQuote>> {
    if (!this.deps.preOpen || symbols.length === 0) return {};
    try {
      return await this.deps.preOpen.preOpenQuotes(symbols);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.deps.logger.warn(
        'Pre-open quotes unavailable; ranking without gap',
        {
          reason,
        },
      );
      return {};
    }
  }

  private async daily(
    symbol: string,
    tradeDate: string,
    limit: number,
  ): Promise<DailyCandle[]> {
    try {
      return await this.deps.daily.readDaily(symbol, tradeDate, limit);
    } catch (error) {
      this.deps.logger.warn('Scanner could not read daily candles', {
        symbol,
        reason: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  private async tier(symbol: string): Promise<FundamentalTier> {
    if (!this.deps.fundamentals) return 'UNSCORED';
    try {
      return await this.deps.fundamentals.tierFor(symbol);
    } catch {
      return 'UNSCORED';
    }
  }
}
