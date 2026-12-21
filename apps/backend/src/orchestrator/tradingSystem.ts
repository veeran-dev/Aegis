import { InProcessBus } from '../bus/inProcessBus';
import type { Clock } from '../clock/clock';
import { istDate } from '../clock/ist';
import { instrumentConfig } from '../config/instruments';
import { marketConfig } from '../config/market';
import { getReferenceData, type ReferenceData } from '../config/referenceData';
import { riskConfig } from '../config/risk';
import { rules } from '../config/rules';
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
  ConfigSectors,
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

/** Everything the trading system needs from the outside world. */
export interface TradingSystemDeps {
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
  if (mode !== 'paper' && !deps.broker) {
    throw new Error('Live mode needs an explicit broker; none is configured.');
  }
  if (mode === 'live' && (!deps.tagStore || !deps.recovery)) {
    throw new Error('Live mode requires durable execution recovery and tags.');
  }
  const referenceData = deps.referenceData ?? getReferenceData();
  const symbols = [
    ...new Set([...deps.watchlist, instrumentConfig.indexSymbol]),
  ];
  const hub = new InProcessBus(clock, mode, logger);
  const master = new InstrumentMaster(clock, deps.instruments, logger);
  const tickSizes = new InstrumentTickSizes(
    clock,
    master,
    instrumentConfig.tickSizes,
    logger,
  );

  const paper =
    mode === 'paper'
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
  });
  const indicators = new IndicatorEngine({
    clock,
    bus: hub.forModule('indicators'),
    reader: deps.candles,
    store: deps.snapshotStore,
    logger,
  });
  const newsBook = new NewsBook();
  const news = deps.news
    ? new NewsService({
        clock,
        bus: hub.forModule('news'),
        source: deps.news.source,
        scorer: new NewsScorer(deps.news.llm, clock, logger),
        store: deps.news.store,
        mapper: new SymbolMapper(deps.watchlist),
        book: newsBook,
        logger,
      })
    : undefined;
  const signals = new SignalEngine({
    clock,
    bus: hub.forModule('signal-engine'),
    history: indicators,
    news: deps.news ? newsBook : new NeutralNews(),
    tickSizes,
    sectors: new ConfigSectors(referenceData),
    events: new ConfigEventCalendar(referenceData),
    logger,
    newId: deps.newId,
  });
  const risk = new RiskManager({
    clock,
    bus: hub.forModule('risk-manager'),
    quotes,
    margin: { availableMargin: () => gateway.availableMargin() },
    restricted: new ConfigRestrictedList({
      asmGsm: referenceData.asmGsm.symbols,
    }),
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
  });

  let cancelSchedule: (() => void) | undefined;
  let running = false;
  /** When the current trading day was started; its session is swept at the end. */
  let dayStartedAt: Date | undefined;

  return {
    hub,
    symbols,
    quotes,
    executor,
    risk,
    signals,
    pipeline,
    get running(): boolean {
      return running;
    },

    /** Raw feed events in (from the Kite collector). */
    ingest(input: PipelineInput): void {
      if (running) pipeline.handleEvent(input);
    },

    /** Pre-market preparation, then live processing for the rest of the day. */
    async startDay(): Promise<void> {
      if (running) return;
      await master.load();
      const historyResults = await loader.ensure(symbols);
      const failed = historyResults.filter((r) => !r.ok);
      if (failed.length > 0) {
        logger.warn('Trading without history for some symbols', {
          symbols: failed.map((r) => r.symbol),
        });
      }
      let previousTradingDay: string | undefined;
      if (
        historyResults.some(
          (r) => r.symbol === instrumentConfig.indexSymbol && r.ok,
        )
      ) {
        try {
          const daily = await deps.candles.readDaily(
            instrumentConfig.indexSymbol,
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
      const closes = new Map<string, number>();
      for (const symbol of deps.watchlist) {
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
      const eligible = deps.watchlist.filter((symbol) => {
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
      // The engine must subscribe before levels.run emits `levels.ready`:
      // the bus does not replay events, and a stock only leaves DISABLED
      // when it sees its levels. Starting it afterwards left every stock
      // DISABLED for the whole day.
      signals.start(eligible, instrumentConfig.indexSymbol);
      await levels.run(symbols);
      await indicators.start(symbols);
      await risk.start();
      await executor.recover();
      executor.start();
      await loadCircuits(deps.circuits, quotes, deps.watchlist, logger);
      pipeline.start(symbols);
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
    },

    /** Stops every module after the session; also used on shutdown. */
    async endDay(): Promise<void> {
      cancelSchedule?.();
      running = false;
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
