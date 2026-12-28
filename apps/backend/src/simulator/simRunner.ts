import type { AnyEnvelope } from '../bus/envelope';
import type { Clock } from '../clock/clock';
import { formatIst, istDayStart, parseHhmm } from '../clock/ist';
import { SimClock } from '../clock/simClock';
import type { RulesConfig } from '../config/rules';
import { REFERENCE_DATA_DIR } from '../config/referenceData';
import { scannerConfig } from '../config/scanner';
import {
  simulatorConfig,
  type SimSpeed,
  type SimulatorConfig,
} from '../config/simulator';
import type { KiteTickEvent } from '../market-data/kiteTickerAdapter';
import type { AppLogger } from '../logger/appLogger';
import type { PreOpenQuote } from '../scanner/ports';
import { Nifty100CsvUniverse } from '../scanner/universe';
import { attachFlowTracer } from '../logger/flowTracer';
import {
  createTradingSystem,
  type TradingSystemDeps,
} from '../orchestrator/tradingSystem';
import type { CircuitLimits, CircuitSource } from '../orchestrator/circuits';
import { MemoryCandleRepository } from '../market-data/candleRepository';
import { PreloadedHistorySource, type SimDayData } from './dayData';
import {
  SimDailyStateStore,
  SimLevelsStore,
  SimSnapshotStore,
} from './memoryStores';
import { SimObserver, type SimReport } from './observer';
import type { RuleOverride } from './ruleOverrides';

const MINUTE_MS = 60_000;
const FIVE_MINUTES_MS = 5 * MINUTE_MS;

export type SimStatus =
  | 'starting'
  | 'running'
  | 'paused'
  | 'finished'
  | 'stopped'
  | 'error';

export interface SimState {
  status: SimStatus;
  date: string;
  instruments: string[];
  /** IST time of the sim clock, e.g. "2026-12-22T10:05:00.000+05:30". */
  simTime: string;
  ticksTotal: number;
  ticksFed: number;
  /** 0..1 of the session (start -> end time). */
  progress: number;
  speed: SimSpeed;
  whatIf: RuleOverride[];
  error?: string;
}

export interface SimRunnerDeps {
  data: SimDayData;
  /** Builds the run's logger; it is given the sim clock (for sim timestamps). */
  createLogger: (clock: Clock) => AppLogger;
  /** Waits real time between simulated minutes (setTimeout in the server). */
  wait: (ms: number) => Promise<void>;
  /** Lets other work (HTTP, SSE) run between steps; setImmediate in the server. */
  yieldToHost?: () => Promise<void>;
  speed?: SimSpeed;
  /** What-if rules for signals, levels and exits; undefined = live rules. */
  rulesConfig?: RulesConfig;
  whatIf?: RuleOverride[];
  /** Every bus event, after the observer saw it (for streaming). */
  onEvent?: (envelope: AnyEnvelope) => void;
  /** Called at each simulated minute and on every status change. */
  onState?: (state: SimState) => void;
  config?: SimulatorConfig;
}

/**
 * Replays one stored day through the complete trading system (market data,
 * levels, indicators, signal engine, risk manager, execution with the
 * PaperBroker) under a simulated clock, all in memory.
 *
 * Time only moves with the SimClock, in steps of at most `maxStepMs` with all
 * async work settled in between, so pausing, resuming or changing speed never
 * changes the result: same input, same events.
 */
export class SimRunner {
  private readonly config: SimulatorConfig;
  private readonly clock: SimClock;
  private readonly observer: SimObserver;
  private readonly start: Date;
  private readonly end: Date;
  private status: SimStatus = 'starting';
  private speed: SimSpeed;
  private ticksFed = 0;
  private stopRequested = false;
  private paused = false;
  /** When paused: run until this time, then pause again (Step). */
  private stepUntil: number | undefined;
  private wake: (() => void) | undefined;
  private error: string | undefined;
  private logger: AppLogger | undefined;

  constructor(private readonly deps: SimRunnerDeps) {
    this.config = deps.config ?? simulatorConfig;
    const dayStart = istDayStart(
      new Date(`${deps.data.date}T12:00:00.000+05:30`),
    ).getTime();
    this.start = new Date(
      dayStart + parseHhmm(this.config.startAt) * MINUTE_MS,
    );
    this.end = new Date(dayStart + parseHhmm(this.config.endAt) * MINUTE_MS);
    this.clock = new SimClock(this.start);
    this.speed = deps.speed ?? 'max';
    const stocks = new Set(
      deps.data.instruments.filter((s) => s !== 'NSE:NIFTY 50'),
    );
    this.observer = new SimObserver(stocks, this.config.maxNearMisses);
  }

  state(): SimState {
    const now = this.clock.now().getTime();
    const span = this.end.getTime() - this.start.getTime();
    return {
      status: this.status,
      date: this.deps.data.date,
      instruments: [...this.deps.data.instruments],
      simTime: formatIst(this.clock.now()),
      ticksTotal: this.deps.data.ticks.length,
      ticksFed: this.ticksFed,
      progress: Math.min(1, Math.max(0, (now - this.start.getTime()) / span)),
      speed: this.speed,
      whatIf: [...(this.deps.whatIf ?? [])],
      ...(this.error ? { error: this.error } : {}),
    };
  }

  report(): SimReport {
    return this.observer.report();
  }

  pause(): void {
    if (this.status !== 'running') return;
    this.paused = true;
    this.stepUntil = undefined;
    this.logger?.info('Simulation paused', { at: formatIst(this.clock.now()) });
  }

  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    this.stepUntil = undefined;
    this.logger?.info('Simulation resumed', {
      at: formatIst(this.clock.now()),
    });
    this.release();
  }

  /** While paused: advance to the next 5-minute boundary, then pause again. */
  step(): void {
    if (!this.paused) return;
    const now = this.clock.now().getTime();
    this.stepUntil =
      Math.floor(now / FIVE_MINUTES_MS) * FIVE_MINUTES_MS + FIVE_MINUTES_MS;
    this.release();
  }

  setSpeed(speed: SimSpeed): void {
    this.speed = speed;
    this.release();
  }

  stop(): void {
    this.stopRequested = true;
    this.release();
  }

  /** Runs the day to the end (or until stopped). Never throws. */
  async run(): Promise<SimReport> {
    const { data } = this.deps;
    const logger = this.deps.createLogger(this.clock);
    this.logger = logger;
    try {
      let dayEnded: () => void = () => undefined;
      const ended = new Promise<void>((resolve) => (dayEnded = resolve));
      const candles = new MemoryCandleRepository();
      let id = 0;
      const system = createTradingSystem({
        clock: this.clock,
        logger,
        mode: 'replay',
        watchlist: data.instruments.filter((s) => s !== 'NSE:NIFTY 50'),
        candles,
        history: new PreloadedHistorySource(data),
        snapshotStore: new SimSnapshotStore(),
        levelsStore: new SimLevelsStore(),
        dailyStateStore: new SimDailyStateStore(),
        circuits: this.circuits(logger),
        ...this.selection(),
        newId: () => `sim-${(id += 1)}`,
        sleep: async () => undefined,
        onDayEnded: async () => dayEnded(),
        ...(this.deps.rulesConfig
          ? { rulesConfig: this.deps.rulesConfig }
          : {}),
      });
      system.hub.onAny((envelope) => {
        this.observer.observe(envelope);
        this.deps.onEvent?.(envelope);
      });
      attachFlowTracer(system.hub, logger);

      logger.info('Simulation starting', {
        date: data.date,
        instruments: data.instruments,
        ticks: data.ticks.length,
        dailyCandles: data.daily.length,
        seedCandles: data.intraday.length,
        whatIf: this.deps.whatIf ?? [],
        speed: this.speed,
      });
      this.setStatus('running');
      await system.startDay();
      system.ingest({ type: 'status', status: 'connected' });

      const ticks = data.ticks;
      let next = 0;
      let pending: KiteTickEvent | undefined;
      for (
        let boundary = this.start.getTime() + MINUTE_MS;
        boundary <= this.end.getTime() && !this.stopRequested;
        boundary += MINUTE_MS
      ) {
        for (
          let tick = pending ?? ticks.at(next);
          tick !== undefined;
          tick = ticks.at(next)
        ) {
          pending = tick;
          const stamp = tick.exchangeTimestamp;
          const at = stamp === null ? Number.NaN : Date.parse(stamp);
          if (at >= boundary) break;
          if (at > this.clock.now().getTime()) {
            await this.advance(new Date(at), () => system.settle());
          }
          if (Number.isFinite(at)) system.ingest(tick);
          pending = undefined;
          next += 1;
          this.ticksFed = next;
        }
        await this.advance(new Date(boundary), () => system.settle());
        this.deps.onState?.(this.state());
        await this.gate(boundary);
      }

      if (this.stopRequested) {
        await system.endDay();
        this.setStatus('stopped');
      } else {
        // The 15:30 schedule already called endDay; wait for it to finish.
        if (system.running) await system.endDay();
        else await ended;
        this.setStatus('finished');
      }
      const report = this.observer.report();
      logger.info('Simulation finished', {
        status: this.status,
        funnel: report.funnel,
        realizedPnl: report.realizedPnl,
      });
      return report;
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
      logger.error('Simulation failed', { reason: this.error });
      this.setStatus('error');
      return this.observer.report();
    }
  }

  /**
   * A replay trades the recorded stocks, minus those the scanner's filters
   * refuse. Every other pick limit is lifted, because the recorded stocks were
   * already ranked on the day. The morning plan ranks them again itself.
   */
  private selection(): Pick<
    TradingSystemDeps,
    'scannerConfig' | 'universe' | 'preOpen'
  > {
    const stocks = this.deps.data.instruments.filter(
      (s) => s !== 'NSE:NIFTY 50',
    );
    // The Nifty 500 file covers stocks outside the Nifty 100. Without it their
    // sector is unknown, and one open position would block every other stock.
    const files = [
      scannerConfig.widerPool.nifty500File,
      scannerConfig.nifty100File,
    ].map((file) =>
      Nifty100CsvUniverse.inDirectory(
        REFERENCE_DATA_DIR,
        file,
        () => this.clock.now(),
        scannerConfig.universeFileMaxAgeDays,
      ),
    );
    const sectors = async () => {
      let known: Readonly<Record<string, string>> = {};
      for (const file of files) {
        try {
          known = { ...known, ...(await file.load()).sectors };
        } catch {
          // Without the file these sectors stay unknown, as before a scan.
        }
      }
      return known;
    };
    return {
      scannerConfig: {
        ...scannerConfig,
        enabled: this.config.applyScannerFilters,
        widerPool: { ...scannerConfig.widerPool, enabled: false },
        widerWatch: { ...scannerConfig.widerWatch, enabled: false },
        topN: stocks.length,
        // The morning plan picks its own few, with the live caps.
        ...(this.deps.rulesConfig?.morningPlan.enabled
          ? {}
          : { maxPerSector: stocks.length, maxPerGroup: stocks.length }),
      },
      universe: {
        load: async () => ({
          source: 'WATCHLIST',
          symbols: stocks,
          sectors: await sectors(),
        }),
      },
      preOpen: { preOpenQuotes: async (symbols) => this.preOpen(symbols) },
    };
  }

  /** Pre-open prices recorded up to now; none when recording began later. */
  private preOpen(symbols: readonly string[]): Record<string, PreOpenQuote> {
    const wanted = new Set(symbols);
    const now = this.clock.now().getTime();
    const quotes: Record<string, PreOpenQuote> = {};
    for (const tick of this.deps.data.ticks) {
      if (
        tick.exchangeTimestamp === null ||
        !(Date.parse(tick.exchangeTimestamp) <= now)
      ) {
        break;
      }
      if (wanted.has(tick.instrument)) {
        quotes[tick.instrument] = { lastPrice: tick.lastPrice };
      }
    }
    return quotes;
  }

  /** Moves the clock to `target` in small steps, settling async work in between. */
  private async advance(
    target: Date,
    settle: () => Promise<void>,
  ): Promise<void> {
    const goal = target.getTime();
    while (this.clock.now().getTime() < goal) {
      const step = Math.min(
        goal,
        this.clock.now().getTime() + this.config.maxStepMs,
      );
      this.clock.advanceTo(new Date(step));
      await settle();
    }
  }

  /** Between simulated minutes: honours stop, pause, step and speed. */
  private async gate(boundary: number): Promise<void> {
    if (this.stepUntil !== undefined && boundary >= this.stepUntil) {
      this.stepUntil = undefined;
      this.logger?.info('Step done', { at: formatIst(this.clock.now()) });
    }
    while (this.paused && this.stepUntil === undefined && !this.stopRequested) {
      this.setStatus('paused');
      await new Promise<void>((resolve) => (this.wake = resolve));
    }
    if (this.stopRequested) return;
    // Stepping counts as running until the step reaches its boundary.
    this.setStatus(
      this.paused && this.stepUntil === undefined ? 'paused' : 'running',
    );
    const delay =
      this.stepUntil !== undefined ? 0 : this.config.speeds[this.speed];
    if (delay > 0) await this.deps.wait(delay);
    else await this.deps.yieldToHost?.();
  }

  private release(): void {
    const wake = this.wake;
    this.wake = undefined;
    wake?.();
  }

  private setStatus(status: SimStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.deps.onState?.(this.state());
  }

  /**
   * Circuit limits from the previous close +/- `assumedCircuitBand`: the
   * recorded ticks do not carry them and risk rejects a symbol without them.
   */
  private circuits(logger: AppLogger): CircuitSource {
    const band = this.config.assumedCircuitBand;
    const daily = this.deps.data.daily;
    return {
      circuitLimits: async (symbols) => {
        const limits: Record<string, CircuitLimits> = {};
        for (const symbol of symbols) {
          const last = daily
            .filter((d) => d.symbol === symbol)
            .sort((a, b) => a.tradeDate.localeCompare(b.tradeDate))
            .pop();
          if (!last) continue;
          limits[symbol] = {
            upper: last.close * (1 + band),
            lower: last.close * (1 - band),
          };
        }
        logger.warn('Simulator: circuit limits assumed from previous close', {
          band,
          limits,
        });
        return limits;
      },
    };
  }
}
