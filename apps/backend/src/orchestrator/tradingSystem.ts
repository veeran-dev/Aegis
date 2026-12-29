import { InProcessBus } from '../bus/inProcessBus';
import type { Clock } from '../clock/clock';
import { istDate } from '../clock/ist';
import { instrumentConfig } from '../config/instruments';
import { marketConfig } from '../config/market';
import { getReferenceData, type ReferenceData } from '../config/referenceData';
import { riskConfig } from '../config/risk';
import { rules, type RulesConfig } from '../config/rules';
import { IndicatorEngine } from '../indicators/engine';
import type { SnapshotStore } from '../indicators/snapshotStore';
import { LevelsService } from '../levels/service';
import type { LevelsStore } from '../levels/levelsStore';
import type { AppLogger } from '../logger/appLogger';
import type { TradingMode } from '../types/core';
import type {
  CandleReader,
  CandleRepository,
  DailyCandleStore,
} from '../market-data/candleRepository';
import {
  CandleBackfiller,
  type SweepResult,
  type HistoricalSource,
  type HistoryBarSource,
} from '../market-data/backfill';
import { HistoryLoader } from '../market-data/historyLoader';
import { sessionFor } from '../market-data/sessionBuckets';
import {
  InstrumentMaster,
  InstrumentTickSizes,
  type InstrumentSource,
} from '../market-data/instrumentMaster';
import {
  MarketPipeline,
  type PipelineInput,
} from '../market-data/marketPipeline';
import type { Broker } from '../execution/broker';
import {
  Executor,
  type OpenPositionReader,
  type SignalTagStore,
} from '../execution/executor';
import { OrderGateway } from '../execution/orderGateway';
import { PaperBroker } from '../execution/paperBroker';
import { attachPaperFeed } from '../execution/paperFeed';
import type { DailyStateStore } from '../risk-manager/ports';
import { TickQuoteCache, ConfigRestrictedList } from '../risk-manager/quotes';
import { RiskManager } from '../risk-manager/riskManager';
import { SignalEngine } from '../signal-engine/engine';
import {
  ConfigEventCalendar,
  DaySectors,
  NeutralNews,
} from '../signal-engine/staticInputs';
import { NewsBook } from '../news/effectiveScore';
import { NewsService } from '../news/newsService';
import type { AnnouncementSource, LlmClient, ScoreStore } from '../news/ports';
import { NewsScorer } from '../news/scorer';
import { SymbolMapper } from '../news/symbolMapper';
import { loadCircuits, type CircuitSource } from './circuits';
import { scheduleDay } from './daySchedule';
import { checkReferenceData } from './referenceDataChecks';
import { Scanner } from '../scanner/scanner';
import { scannerConfig, type ScannerConfig } from '../config/scanner';
import type {
  CorporateActionSource,
  FeedControl,
  PreOpenSource,
} from '../scanner/ports';
import type { UniverseProvider } from '../scanner/universe';
import type { SelectionStore } from '../scanner/selectionStore';

/** Everything the trading system needs from the outside world. */
export interface TradingSystemDeps {
  /**
   * Stocks recorded recently (any day in the last week). After the close their
   * 5m/15m history is topped up to the volume-baseline sessions, so those days
   * can be replayed with the time-of-day volume ratio.
   */
  recentlyRecorded?: () => Promise<string[]>;
  /**
   * After a full session only (not on a mid-session stop), once history is
   * topped up: e.g. the nightly replay comparison. Runs in the background.
   */
  afterClose?: (tradeDate: string) => Promise<void>;
  clock: Clock;
  logger: AppLogger;
  mode: TradingMode;
  /** Stocks to trade; the regime index is added automatically. */
  watchlist: readonly string[];
  /** One validated snapshot, shared across all reference-data consumers. */
  referenceData?: ReferenceData;
  candles: CandleRepository & CandleReader & DailyCandleStore;
  history: HistoryBarSource & HistoricalSource;
  instruments?: InstrumentSource;
  snapshotStore: SnapshotStore;
  levelsStore: LevelsStore;
  dailyStateStore: DailyStateStore;
  circuits: CircuitSource;
  /** Pre-open prices for the scanner (Kite quotes); without it the scanner ranks without gaps. */
  preOpen?: PreOpenSource;
  /** Split and bonus ex-dates, so the scanner can skip those stocks. */
  corporateActions?: CorporateActionSource;
  /** Stocks the scanner searches each morning; without it the watchlist is traded. */
  universe?: UniverseProvider;
  /** Today's saved picks, so a restart resumes the same stocks. */
  selections?: SelectionStore;
  /** Points the live feed at today's instruments; without it the feed is left as is. */
  feed?: FeedControl;
  /**
   * More stocks to stream today ("NSE:TCS" and company name) for a reader
   * outside this system. Their ticks and news are not traded on here.
   */
  alsoStream?: () => Promise<Array<{ instrument: string; company: string }>>;
  /** Overrides config/scanner.ts (tests, replays). */
  scannerConfig?: ScannerConfig;
  /**
   * Overrides config/rules.ts for signals, levels and exits. Simulator what-if
   * runs only: the live runtime never passes it. Risk limits cannot be overridden.
   */
  rulesConfig?: RulesConfig;
  /** Switches on the practice entries; refused in live mode. */
  practice?: boolean;
  newId: () => string;
  /** Omit for the PaperBroker; a live broker is only accepted when mode is live. */
  broker?: Broker;
  recovery?: OpenPositionReader;
  tagStore?: SignalTagStore;
  /** News is optional: without all three, signals see a neutral score. */
  news?: { source: AnnouncementSource; llm: LlmClient; store: ScoreStore };
  /** Runs after the session is wound down (for example the analytics ETL). */
  onDayEnded?: () => Promise<void>;
  /** Waits for rate limits; defaults to Clock timers (tests pass an instant one). */
  sleep?: (ms: number) => Promise<void>;
}

/** Paper margin: intraday leverage of 5x. */
const PAPER_MARGIN_FACTOR = 0.2;

/**
 * Composition root of the trading pipeline: builds every module with its
 * ports, attached to one in-process bus. No I/O of its own, so it runs the
 * same in the app, in replay and in tests.
 */
export function createTradingSystem(deps: TradingSystemDeps) {
  const { clock, logger, mode } = deps;
  /** Paper, replay and backtest all trade against the in-process PaperBroker. */
  const simulated = mode !== 'live';
  if (mode === 'live' && !deps.broker) {
    throw new Error('Live mode needs an explicit broker; none is configured.');
  }
  if (mode === 'live' && (!deps.tagStore || !deps.recovery)) {
    throw new Error('Live mode requires durable execution recovery and tags.');
  }
  const baseRules = deps.rulesConfig ?? rules;
  const rulesConfig: RulesConfig = deps.practice
    ? { ...baseRules, practice: { ...baseRules.practice, enabled: true } }
    : baseRules;
  if (mode === 'live' && rulesConfig.practice.enabled) {
    throw new Error('Practice mode is paper only and cannot run live.');
  }
  const referenceData = deps.referenceData ?? getReferenceData();
  const indexSymbol = instrumentConfig.indexSymbol;
  const withIndex = (stocks: readonly string[]) => [
    ...new Set([...stocks, indexSymbol]),
  ];
  /** Instruments streamed and processed today: picks, held stocks, the index. */
  let symbols = withIndex(deps.watchlist);
  /** Streamed for `alsoStream` only; their ticks stay out of the pipeline. */
  let streamOnly = new Set<string>();
  /** Stocks that may open new trades today. */
  let picks: string[] = [];
  /** The universe the scanner ranked today (re-ranked at 09:12). */
  let dayUniverse:
    | { symbols: string[]; sectors: Record<string, string> }
    | undefined;
  const hub = new InProcessBus(clock, mode, logger);
  const master = new InstrumentMaster(clock, deps.instruments, logger);
  const tickSizes = new InstrumentTickSizes(
    clock,
    master,
    instrumentConfig.tickSizes,
    logger,
  );

  const paper =
    simulated && !deps.broker
      ? new PaperBroker({
          clock,
          logger,
          tickSize: (symbol) => tickSizes.tickSize(symbol),
          capital: riskConfig.capital,
          marginFactor: PAPER_MARGIN_FACTOR,
        })
      : undefined;
  const broker = deps.broker ?? paper;
  if (!broker) throw new Error('No broker available.');
  const gateway = new OrderGateway({ clock, broker, sleep: deps.sleep });

  const quotes = new TickQuoteCache();
  quotes.attach(hub.forModule('risk-manager'));
  if (paper) attachPaperFeed(hub.forModule('execution'), paper);

  const alert = hub.forModule('orchestrator');
  const market = hub.forModule('market-data');
  const repairs = new CandleBackfiller({
    clock,
    source: deps.history,
    repository: deps.candles,
    emitRepaired: (event) => market.emit('candle.repaired', event),
    alert: (level, message) => alert.emit('system.alert', { level, message }),
    logger,
    sleep: deps.sleep,
  });
  const pipeline = new MarketPipeline({
    clock,
    bus: market,
    repository: deps.candles,
    logger,
    repairs,
  });
  const loader = new HistoryLoader({
    clock,
    sleep: deps.sleep,
    source: deps.history,
    candles: deps.candles,
    daily: deps.candles,
    logger,
    alert: (level, message) => alert.emit('system.alert', { level, message }),
  });
  const levels = new LevelsService({
    clock,
    bus: hub.forModule('levels'),
    daily: deps.candles,
    intraday: deps.candles,
    store: deps.levelsStore,
    logger,
    cpr: rulesConfig.cpr,
    planRules: rulesConfig,
  });
  const indicators = new IndicatorEngine({
    clock,
    bus: hub.forModule('indicators'),
    reader: deps.candles,
    store: deps.snapshotStore,
    logger,
  });
  const newsBook = new NewsBook();
  // Starts with the configured watchlist; each day adds the universe (with
  // company names, which the NSE RSS gives instead of symbols) and the picks.
  const newsMapper = new SymbolMapper(deps.watchlist);
  const news = deps.news
    ? new NewsService({
        clock,
        bus: hub.forModule('news'),
        source: deps.news.source,
        scorer: new NewsScorer(deps.news.llm, clock, logger),
        store: deps.news.store,
        mapper: newsMapper,
        book: newsBook,
        logger,
        alert: (level, message) =>
          hub
            .forModule('orchestrator')
            .emit('system.alert', { level, message }),
      })
    : undefined;
  const daySectors = new DaySectors(referenceData.sectors);
  const signals = new SignalEngine({
    clock,
    bus: hub.forModule('signal-engine'),
    history: indicators,
    news: deps.news ? newsBook : new NeutralNews(),
    tickSizes,
    sectors: daySectors,
    events: new ConfigEventCalendar(referenceData),
    logger,
    newId: deps.newId,
    config: rulesConfig,
  });
  const risk = new RiskManager({
    clock,
    bus: hub.forModule('risk-manager'),
    quotes,
    margin: { availableMargin: () => gateway.availableMargin() },
    restricted: new ConfigRestrictedList({
      asmGsm: referenceData.asmGsm.symbols,
    }),
    sectorOf: (symbol) => daySectors.sectorOf(symbol),
    groupOf: (symbol) => referenceData.groups[symbol],
    store: deps.dailyStateStore,
    logger,
  });
  const executor = new Executor({
    clock,
    bus: hub.forModule('execution'),
    gateway,
    tickSizes,
    logger,
    newId: deps.newId,
    recovery: deps.recovery,
    tagStore: deps.tagStore,
    rulesConfig,
  });

  const scanner = new Scanner({
    clock,
    bus: hub.forModule('scanner'),
    daily: deps.candles,
    news: deps.news ? newsBook : new NeutralNews(),
    sectors: referenceData.sectors,
    groups: referenceData.groups,
    restricted: referenceData.asmGsm.symbols,
    ...(deps.preOpen ? { preOpen: deps.preOpen } : {}),
    tickSize: (symbol) => master.tickSize(symbol),
    ...(deps.corporateActions
      ? { corporateActions: deps.corporateActions }
      : {}),
    symbolForCompany: (name) => newsMapper.map('', name),
    logger,
    alert: (level, message) => alert.emit('system.alert', { level, message }),
    // The morning plan sets its own number of picks.
    config: rulesConfig.morningPlan.enabled
      ? {
          ...(deps.scannerConfig ?? scannerConfig),
          topN: rulesConfig.morningPlan.stocks,
          widerWatch: { ...scannerConfig.widerWatch, enabled: false },
        }
      : deps.scannerConfig ?? scannerConfig,
    dailyMovers: rulesConfig.dailyMovers,
  });

  let cancelSchedule: (() => void) | undefined;
  let running = false;
  /** Wind-downs still saving; `running` is already false by then. */
  let ending = 0;
  /** When the current trading day was started; its session is swept at the end. */
  let dayStartedAt: Date | undefined;

  const fallback = (reason: string): string[] => {
    const message = `Trading the MARKET_DATA_WATCHLIST stocks today: ${reason}`;
    logger.warn(message);
    alert.emit('system.alert', { level: 'warn', message });
    dayUniverse = undefined;
    return [...deps.watchlist];
  };

  /** The universe's sectors for watchlist stocks, which the scanner did not pick. */
  const loadSectors = async (): Promise<void> => {
    if (!deps.universe) return;
    try {
      daySectors.setUniverse((await deps.universe.load()).sectors);
    } catch (error) {
      logger.warn('Universe sectors unavailable', {
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  };

  /** Today's picks: saved ones after a restart, else a fresh scan, else the watchlist. */
  const choosePicks = async (
    previousTradingDay: string | undefined,
  ): Promise<string[]> => {
    if (!scanner.enabled) {
      await loadSectors();
      return fallback('scanner disabled');
    }
    if (!deps.universe) return fallback('no stock universe configured');
    const today = istDate(clock.now());
    try {
      const saved = await deps.selections?.load(today);
      if (saved && (saved.stage === 'PRE_OPEN' || !scanner.isBeforePreOpen())) {
        logger.info("Resuming today's saved picks", {
          stage: saved.stage,
          picks: saved.selected,
        });
        // Sectors still come from the universe, for the same-sector filter.
        try {
          const universe = await deps.universe.load();
          daySectors.setUniverse(universe.sectors);
          newsMapper.add(await scanner.pool(universe.symbols), universe.names);
        } catch (error) {
          logger.warn('Universe sectors unavailable after resume', {
            reason: error instanceof Error ? error.message : String(error),
          });
        }
        return saved.selected;
      }
    } catch (error) {
      logger.warn('Saved picks unavailable; scanning again', {
        reason: error instanceof Error ? error.message : String(error),
      });
    }
    let universe;
    try {
      universe = await deps.universe.load();
    } catch (error) {
      return fallback(
        `universe unavailable (${
          error instanceof Error ? error.message : String(error)
        })`,
      );
    }
    daySectors.setUniverse(universe.sectors);
    if (universe.warning) {
      logger.warn(universe.warning);
      alert.emit('system.alert', { level: 'warn', message: universe.warning });
    }
    const known = universe.symbols.filter(
      (symbol) => master.tickSize(symbol) !== undefined,
    );
    // Without an instrument master (e.g. it failed to load) keep everything.
    const listed = known.length > 0 ? known : universe.symbols;
    const ready = await loader.ensureDaily(listed, previousTradingDay);
    const pool = await scanner.pool(ready);
    // The news module reads filings of these stocks only, not of a whole index.
    newsMapper.add(
      ready.length === pool.length ? universe.symbols : pool,
      universe.names,
    );
    dayUniverse = { symbols: pool, sectors: { ...universe.sectors } };
    const stage = scanner.isBeforePreOpen() ? 'PRE_MARKET' : 'PRE_OPEN';
    const selection = await scanner.run(stage, dayUniverse);
    if (!selection) return fallback('scan failed');
    return selection.selected;
  };

  /**
   * After the close, when Kite is idle: earlier sessions for stocks recorded
   * in the last week, for replays. Read-only market history; never throws.
   */
  const topUpRecordedHistory = async (): Promise<void> => {
    if (!deps.recentlyRecorded) return;
    try {
      const recorded = await deps.recentlyRecorded();
      if (recorded.length === 0) return;
      const results = await loader.ensure(recorded);
      logger.info('History topped up for replays', {
        symbols: recorded.length,
        failed: results.filter((r) => !r.ok).map((r) => r.symbol),
      });
    } catch (error) {
      logger.warn('History top-up for replays failed', {
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  };

  /** Stocks of `alsoStream` that Kite knows: one unknown name stops the feed. */
  const loadStreamOnly = async (): Promise<void> => {
    streamOnly = new Set();
    if (!deps.alsoStream) return;
    try {
      const wanted = await deps.alsoStream();
      const known = wanted.filter(
        (s) => master.tickSize(s.instrument) !== undefined,
      );
      if (known.length < wanted.length) {
        logger.warn('Stocks not in the instrument list are not streamed', {
          symbols: wanted
            .filter((s) => !known.includes(s))
            .map((s) => s.instrument),
        });
      }
      newsMapper.add(
        known.map((s) => s.instrument),
        Object.fromEntries(known.map((s) => [s.instrument, s.company])),
      );
      streamOnly = new Set(
        known.map((s) => s.instrument).filter((s) => !symbols.includes(s)),
      );
    } catch (error) {
      logger.error('Extra stocks could not be loaded', {
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  };

  /** Loads, subscribes and starts processing for `stocks` (today's picks). */
  const activate = async (stocks: readonly string[]): Promise<void> => {
    const held = executor.openSymbols();
    symbols = withIndex([...stocks, ...held]);
    newsMapper.add([...stocks, ...held]);
    const historyResults = await loader.ensure(symbols);
    const failed = historyResults.filter((r) => !r.ok);
    if (failed.length > 0) {
      logger.warn('Trading without history for some symbols', {
        symbols: failed.map((r) => r.symbol),
      });
    }
    const closes = new Map<string, number>();
    for (const symbol of stocks) {
      if (master.tickSize(symbol) !== undefined) continue;
      try {
        const daily = await deps.candles.readDaily(
          symbol,
          istDate(clock.now()),
          1,
        );
        const previous = daily[daily.length - 1];
        if (previous) closes.set(symbol, previous.close);
      } catch (error) {
        logger.warn('Previous close unavailable for tick size', {
          symbol,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }
    tickSizes.setPreviousCloses(closes);
    const eligible = stocks.filter((symbol) => {
      try {
        tickSizes.tickSize(symbol);
        return true;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        logger.error('Symbol excluded: tick size unavailable', {
          symbol,
          reason,
        });
        alert.emit('system.alert', {
          level: 'error',
          message: `Tick size unavailable for ${symbol}; excluded today`,
        });
        return false;
      }
    });
    picks = eligible;
    newsMapper.add(eligible);
    const noSector = eligible.filter((s) => !daySectors.sectorOf(s));
    if (noSector.length > 0) {
      logger.warn(
        'Picks without a sector can only trade while nothing else is open',
        {
          symbols: noSector,
        },
      );
    }
    // The engine must subscribe before levels.run emits `levels.ready`
    // (the bus does not replay events); risk and the executor already are.
    signals.start(eligible, indexSymbol);
    await levels.run(symbols);
    await indicators.start(symbols);
    await loadCircuits(deps.circuits, quotes, [...stocks, ...held], logger);
    if (deps.feed) {
      await loadStreamOnly();
      try {
        await deps.feed.subscribe([...symbols, ...streamOnly]);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        logger.error("Could not point the feed at today's stocks", {
          reason,
        });
        alert.emit('system.alert', {
          level: 'critical',
          message: `Market feed not subscribed to today's stocks: ${reason}`,
        });
      }
    }
    pipeline.start(symbols);
    logger.info('Trading today', { picks: eligible, held, symbols });
  };

  /** 09:12: re-rank with the pre-open gap; switch stocks if the picks changed. */
  const repick = async (): Promise<void> => {
    if (!running || !dayUniverse) return;
    const selection = await scanner.run('PRE_OPEN', dayUniverse);
    if (!selection || !running) return;
    const next = selection.selected;
    const same =
      next.length === picks.length && next.every((s) => picks.includes(s));
    if (same) return;
    if (clock.now().getTime() >= sessionFor(clock.now()).open.getTime()) {
      logger.warn(
        'Pre-open picks arrived after the open; keeping earlier picks',
      );
      return;
    }
    await activate(next);
  };

  return {
    hub,
    get symbols(): readonly string[] {
      return symbols;
    },
    get picks(): readonly string[] {
      return picks;
    },
    quotes,
    executor,
    risk,
    signals,
    scanner,
    pipeline,
    get running(): boolean {
      return running;
    },
    /** The day runs, or its last saves and repairs are not finished yet. */
    get busy(): boolean {
      return running || ending > 0;
    },

    /** Raw feed events in (from the Kite collector). */
    ingest(input: PipelineInput): void {
      if (!running) return;
      if (input.type === 'tick' && streamOnly.has(input.instrument)) return;
      pipeline.handleEvent(input);
    },

    /**
     * Start of day: recover state, find today's stocks (scanner), load and
     * stream them, then process live. If the day starts before 09:12 the
     * picks are re-ranked at 09:12 with the pre-open gap.
     */
    async startDay(): Promise<void> {
      if (running) return;
      scanner.reset();
      await master.load();
      // Everything that must hear `levels.ready`, and the executor's recovered
      // positions (their stocks stay streamed), come first.
      await risk.start();
      await executor.recover();
      executor.start();

      // The index's history gives the previous trading day.
      const indexReady = (await loader.ensure([indexSymbol]))[0]?.ok ?? false;
      let previousTradingDay: string | undefined;
      if (indexReady) {
        try {
          const daily = await deps.candles.readDaily(
            indexSymbol,
            istDate(clock.now()),
            1,
          );
          previousTradingDay = daily[0]?.tradeDate;
        } catch (error) {
          logger.warn('Unable to read previous trading day', {
            reason: error instanceof Error ? error.message : String(error),
          });
        }
      }
      checkReferenceData(
        referenceData,
        deps.watchlist,
        clock,
        logger,
        alert,
        previousTradingDay,
      );

      await activate(await choosePicks(previousTradingDay));
      await news?.start();
      cancelSchedule = scheduleDay(
        clock,
        { squareOff: rules.time.squareOff, close: marketConfig.session.close },
        {
          onSquareOff: () => void executor.squareOffAll(),
          onClose: () => void this.endDay(),
        },
      );
      running = true;
      dayStartedAt = clock.now();
      if (dayUniverse && scanner.isBeforePreOpen()) {
        scanner.schedulePreOpen(() => void repick());
      }
    },

    /** Stops every module after the session; also used on shutdown. */
    async endDay(): Promise<void> {
      ending += 1;
      try {
        await this.windDown();
      } finally {
        ending -= 1;
      }
    },

    async windDown(): Promise<void> {
      cancelSchedule?.();
      running = false;
      scanner.stop();
      news?.stop();
      signals.stop();
      risk.stop();
      executor.stop();
      await pipeline.stop();
      await this.settle();
      const day = dayStartedAt;
      dayStartedAt = undefined;
      if (day && clock.now().getTime() >= sessionFor(day).close.getTime()) {
        await this.repairDay(day);
        await topUpRecordedHistory();
        if (deps.afterClose) {
          const tradeDate = istDate(day);
          void deps.afterClose(tradeDate).catch((error: unknown) => {
            logger.error('After-close task failed', {
              reason: error instanceof Error ? error.message : String(error),
            });
          });
        }
      }
      try {
        await deps.onDayEnded?.();
      } catch (error) {
        logger.error('End-of-day task failed', {
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    },

    /**
     * Repairs missing or dirty 5m/15m candles of the session containing
     * `day` from Kite history. Runs automatically after the close; can also
     * be called for an earlier day. Never throws.
     */
    async repairDay(day: Date): Promise<SweepResult[]> {
      try {
        const results = await repairs.sweep(
          deps.candles,
          symbols,
          day,
          clock.now(),
        );
        const buckets = results.reduce((n, r) => n + r.buckets, 0);
        logger.info('Candle sweep finished', {
          tradeDate: istDate(day),
          buckets,
          symbols: results.filter((r) => r.buckets > 0).map((r) => r.symbol),
        });
        return results;
      } catch (error) {
        logger.error('Candle sweep failed', {
          tradeDate: istDate(day),
          reason: error instanceof Error ? error.message : String(error),
        });
        return [];
      }
    },

    async settle(): Promise<void> {
      await pipeline.settle();
      await levels.settle();
      await indicators.settle();
      await risk.settle();
      await executor.settle();
    },
  };
}

export type TradingSystem = ReturnType<typeof createTradingSystem>;
