import {
  Injectable,
  Logger,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { Pool } from 'pg';
import { v7 as uuidv7 } from 'uuid';
import { RealClock } from '../clock/realClock';
import { instrumentConfig } from '../config/instruments';
import {
  isTradingEnabled,
  loadTradingEnv,
  type TradingEnv,
} from '../config/env';
import { PgSnapshotStore } from '../indicators/snapshotStore';
import { PgLevelsStore } from '../levels/levelsStore';
import {
  createAppLogger,
  dailyLogPath,
  type AppLogger,
} from '../logger/appLogger';
import { attachFlowTracer } from '../logger/flowTracer';
import { EventLogger } from '../logger/eventLogger';
import { PgEventSink } from '../logger/eventSink';
import { NdjsonSpillStore } from '../logger/ndjsonSpillStore';
import { PgCandleRepository } from '../market-data/candleRepository';
import { KiteHistoricalSource } from '../market-data/kite-historical.source';
import { KiteInstrumentSource } from '../market-data/instrumentMaster';
import { MarketDataCollector } from '../market-data/market-data-collector.service';
import { MarketDataService } from '../market-data/market-data.service';
import { AnthropicClient } from '../news/anthropicClient';
import { NseAnnouncementSource } from '../news/nseSource';
import { NseRssAnnouncementSource } from '../news/nseRssSource';
import { NseCorporateActions } from '../scanner/nseCorporateActions';
import { PgScoreStore } from '../news/pgScoreStore';
import { newsConfig } from '../config/news';
import { DomainWriter } from '../logger/domainWriter';
import { PgExecutionStore } from '../execution/executionStore';
import { AnalyticsService } from '../analytics/analytics.service';
import { istDate } from '../clock/ist';
import { PgDailyStateStore } from '../risk-manager/dailyStateStore';
import { ConfigRestrictedList } from '../risk-manager/quotes';
import { createTradingSystem, type TradingSystem } from './tradingSystem';
import { DayRoller } from './dayRoller';
import { dayWindow } from '../config/dayWindow';
import { marketConfig } from '../config/market';
import { scannerConfig } from '../config/scanner';
import { REFERENCE_DATA_DIR } from '../config/referenceData';
import {
  FnoUniverse,
  Nifty100CsvUniverse,
  type UniverseProvider,
} from '../scanner/universe';
import { PgSelectionStore } from '../scanner/selectionStore';
import { simulatorConfig } from '../config/simulator';
import { runNightlyComparison } from '../simulator/nightly';
import { loadAllRunConfigs } from '../simulator/runConfigs';
import { NewsScorer } from '../news/scorer';
import { fetchFilings } from '../picks/filings';
import { readMissedNews } from './missedNews';
import { PickDesk } from '../pick-trades/desk';
import { PickTicks } from '../pick-trades/ticks';
import { PgPickTradesStore } from '../pick-trades/pgStore';
import type { PickTradesView } from '../pick-trades/types';

export interface TradingHealth {
  enabled: boolean;
  mode: string;
  running: boolean;
  killSwitch: boolean;
  openPositions: number;
  watchlist: readonly string[];
  /** IST date of the trading day this process last started. */
  tradeDate?: string;
  events?: ReturnType<EventLogger['stats']>;
}

/**
 * Nest lifecycle around the trading system. It is opt-in
 * (`TRADING_ENABLED=true`) and starts the day when the market-data collector
 * first reports a connected feed, which is after the Kite login. Paper mode
 * only: live needs a KiteBroker that does not exist yet.
 */
@Injectable()
export class TradingRuntime implements OnModuleInit, OnApplicationShutdown {
  private readonly nest = new Logger(TradingRuntime.name);
  private env?: TradingEnv;
  private pool?: Pool;
  private eventLogger?: EventLogger;
  private system?: TradingSystem;
  private roller?: DayRoller;
  private pickDesk?: PickDesk;
  private unsubscribe?: () => void;
  private logger?: AppLogger;
  private domainWriter?: DomainWriter;
  private shuttingDown = false;
  private comparing = false;
  /** The trading day whose wind-down has finished. */
  private endedFor?: string;

  constructor(
    private readonly collector: MarketDataCollector,
    private readonly marketData: MarketDataService,
    private readonly history: KiteHistoricalSource,
    private readonly analytics: AnalyticsService,
    private readonly instruments: KiteInstrumentSource,
  ) {}

  async onModuleInit(): Promise<void> {
    if (!isTradingEnabled()) {
      this.nest.log('Trading pipeline disabled (TRADING_ENABLED is not true).');
      return;
    }
    const env = loadTradingEnv();
    this.env = env;
    if (env.mode !== 'paper') {
      throw new Error(
        'Only TRADING_MODE=paper is supported until a live broker is added.',
      );
    }
    const clock = new RealClock();
    const logFile = dailyLogPath(env.logDir, 'trading', istDate(clock.now()));
    const logger = createAppLogger({
      level: env.logLevel,
      mode: env.mode,
      filePath: logFile,
    });
    this.nest.log(`Trading log file: ${logFile}`);
    this.logger = logger;
    if (env.practice) {
      this.nest.log(
        'Practice mode is ON: simple practice entries also trade on paper.',
      );
    }
    const pool = new Pool({ connectionString: env.databaseUrl });
    this.pool = pool;
    const candles = new PgCandleRepository(pool);
    const watchlist = env.watchlist.filter(
      (symbol) => symbol !== instrumentConfig.indexSymbol,
    );
    if (watchlist.length === env.watchlist.length) {
      this.nest.warn(
        `${instrumentConfig.indexSymbol} is missing from MARKET_DATA_WATCHLIST; the market regime needs it.`,
      );
    }

    const domainWriter = new DomainWriter(pool, env.mode, logger);
    this.domainWriter = domainWriter;
    const executionStore = new PgExecutionStore(pool, env.mode, () =>
      domainWriter.settle(),
    );
    const news = env.anthropicApiKey
      ? {
          source:
            newsConfig.source === 'NSE_API'
              ? new NseAnnouncementSource()
              : new NseRssAnnouncementSource(),
          llm: new AnthropicClient(
            env.anthropicApiKey,
            env.anthropicModel ?? newsConfig.llm.model,
          ),
          store: new PgScoreStore(pool, env.mode, () => clock.now()),
        }
      : undefined;
    const pickDesk = env.picksTrading
      ? new PickDesk({
          clock,
          store: new PgPickTradesStore(pool),
          circuits: (instruments) => this.marketData.circuitLimits(instruments),
          restricted: new ConfigRestrictedList(),
          killSwitchOn: () => this.system?.risk.isKillSwitchOn ?? true,
          news: { read: news !== undefined, exit: env.picksNewsExit },
          logger,
        })
      : undefined;
    this.pickDesk = pickDesk;
    if (pickDesk) this.nest.log('Daily picks are traded on paper.');
    let missedNewsFor: string | undefined;
    const system = createTradingSystem({
      ...(pickDesk
        ? {
            alsoStream: async () => {
              const stocks = await pickDesk.start();
              const today = istDate(clock.now());
              // The day's start may ask twice (again at 09:12).
              if (news && missedNewsFor !== today) {
                missedNewsFor = today;
                // In the background: the day does not wait for it.
                void readMissedNews(pickDesk.newsGaps(), {
                  clock,
                  store: news.store,
                  scorer: new NewsScorer(news.llm, clock, logger),
                  filings: fetchFilings,
                  deliver: (score) => pickDesk.onNews(score),
                  logger,
                }).then((problem) => pickDesk.onNewsProblem(problem));
              }
              return stocks;
            },
          }
        : {}),
      recentlyRecorded: async () =>
        (
          await pool.query<{ instrument: string }>(
            `SELECT DISTINCT instrument FROM market_ticks
             WHERE received_at >= now() - interval '8 days' ORDER BY 1`,
          )
        ).rows.map((r) => r.instrument),
      clock,
      afterClose: async (tradeDate) => {
        if (!simulatorConfig.nightly.enabled || this.shuttingDown) return;
        this.comparing = true;
        try {
          await this.nightlyComparison(pool, tradeDate, logger);
        } finally {
          this.comparing = false;
        }
      },
      onDayEnded: async () => {
        await domainWriter.settle();
        await this.analytics.runDay(istDate(clock.now()), env.mode);
        this.endedFor = this.roller?.tradeDate;
      },
      logger,
      mode: env.mode,
      practice: env.practice,
      watchlist,
      candles,
      history: this.history,
      instruments: this.instruments,
      snapshotStore: new PgSnapshotStore(pool),
      levelsStore: new PgLevelsStore(pool),
      dailyStateStore: new PgDailyStateStore(pool, env.mode),
      tagStore: executionStore,
      circuits: this.marketData,
      preOpen: this.marketData,
      corporateActions: new NseCorporateActions(),
      universe: this.universe(clock),
      selections: new PgSelectionStore(pool, env.mode),
      feed: {
        subscribe: (instruments) => this.collector.resubscribe(instruments),
      },
      newId: uuidv7,
      news,
    });
    if (!env.anthropicApiKey) {
      this.nest.warn('ANTHROPIC_API_KEY is not set; news stays neutral.');
    }
    this.system = system;

    if (pickDesk) {
      system.hub
        .forModule('orchestrator')
        .on('news.scored', (event) => pickDesk.onNews(event.payload));
    }
    domainWriter.attach(system.hub);
    attachFlowTracer(system.hub, logger);
    this.eventLogger = new EventLogger(
      clock,
      new PgEventSink(pool),
      new NdjsonSpillStore(env.eventSpillDir),
      logger,
    );
    this.eventLogger.attach(system.hub);
    await this.eventLogger.start();

    const roller = new DayRoller({
      clock,
      system,
      startFrom: dayWindow.startFrom,
      close: marketConfig.session.close,
      isConnected: () => this.collector.getStatus().status === 'connected',
      onSkipped: (reason) => this.nest.log(reason),
      onStarted: (tradeDate) =>
        this.nest.log(`Trading day ${tradeDate} started (paper).`),
      onFailed: (tradeDate, error) =>
        logger.error('Trading day failed to start', {
          tradeDate,
          reason: error instanceof Error ? error.message : String(error),
        }),
    });
    this.roller = roller;
    const pickTicks = pickDesk && new PickTicks(pickDesk);
    this.unsubscribe = this.collector.subscribe((event) => {
      if (event.type === 'status' && event.status === 'connected') {
        void roller.onConnected();
      }
      system.ingest(event);
      pickTicks?.handle(event);
    });
  }

  /** The configured stock universe for the scanner (config/scanner.ts). */
  private universe(clock: { now(): Date }): UniverseProvider {
    const nifty100 = Nifty100CsvUniverse.inDirectory(
      REFERENCE_DATA_DIR,
      scannerConfig.nifty100File,
      () => clock.now(),
      scannerConfig.universeFileMaxAgeDays,
    );
    if (scannerConfig.widerPool.enabled) {
      return Nifty100CsvUniverse.inDirectory(
        REFERENCE_DATA_DIR,
        scannerConfig.widerPool.nifty500File,
        () => clock.now(),
        scannerConfig.universeFileMaxAgeDays,
        'NIFTY500',
      );
    }
    if (scannerConfig.universe === 'FNO') {
      // Industries from the Nifty 100 file (when present) cap sectors for F&O too.
      return new FnoUniverse(this.instruments, async () => {
        return (await nifty100.load()).sectors;
      });
    }
    return nifty100;
  }

  health(): TradingHealth {
    return {
      enabled: this.env?.tradingEnabled ?? false,
      mode: this.env?.mode ?? 'paper',
      running: this.system?.running ?? false,
      killSwitch: this.system?.risk.isKillSwitchOn ?? false,
      openPositions: this.system?.executor.openPositionCount() ?? 0,
      watchlist: this.env?.watchlist ?? [],
      tradeDate: this.roller?.tradeDate,
      events: this.eventLogger?.stats(),
    };
  }

  /** The day runs, is being saved, or is being replayed for the configs. */
  get busy(): boolean {
    return (this.system?.busy ?? false) || this.comparing;
  }

  /** Today's paper trades of the daily picks and those still held. */
  pickTrades(): PickTradesView {
    return this.pickDesk?.view() ?? { enabled: false, trades: [] };
  }

  /** Replays the day for every configs/*.json; results in config_scorecards. */
  private async nightlyComparison(
    pool: Pool,
    tradeDate: string,
    logger: AppLogger,
  ): Promise<void> {
    const configs = loadAllRunConfigs();
    if (configs.length === 0) return;
    const started = performance.now();
    logger.info('Nightly comparison started', {
      tradeDate,
      configs: configs.map((c) => c.name),
    });
    const rows = await runNightlyComparison({
      readPool: pool,
      writePool: pool,
      date: tradeDate,
      configs,
    });
    logger.info('Nightly comparison finished', {
      tradeDate,
      seconds: Math.round((performance.now() - started) / 1000),
      results: rows.map((r) => ({
        config: r.config,
        trades: r.totals.trades,
        netR: r.totals.totalR,
        netPnl: r.totals.netPnl,
      })),
    });
  }

  async onApplicationShutdown(): Promise<void> {
    this.shuttingDown = true;
    this.unsubscribe?.();
    await this.pickDesk?.stop();
    // A day that already ended is saved; ending it again would only repeat it.
    if (!this.endedFor || this.endedFor !== this.roller?.tradeDate) {
      await this.system?.endDay();
    }
    await this.domainWriter?.settle();
    await this.eventLogger?.stop();
    await this.pool?.end();
  }
}
