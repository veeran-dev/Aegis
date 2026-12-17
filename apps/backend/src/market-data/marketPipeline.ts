import type { Bus } from '../bus/bus';
import type { Clock } from '../clock/clock';
import { marketConfig, type MarketConfig } from '../config/market';
import type { AppLogger } from '../logger/appLogger';
import type { Candle } from '../types/candle';
import type { AlertLevel } from '../types/core';
import { FifteenMinuteAggregator } from './aggregate15m';
import { CandleBuilder, type GapWindow } from './candleBuilder';
import type { CandleRepository } from './candleRepository';
import { FeedHealthMonitor } from './feedHealth';
import { toNormalizedTick, type KiteTickEvent } from './kiteTickerAdapter';
import { sessionFor } from './sessionBuckets';
import { TickCleaner, type DropReason } from './tickCleaner';

/** The part of the collector's event stream the pipeline understands. */
export type PipelineInput =
  | KiteTickEvent
  | { type: 'status'; status: string }
  | { type: 'freshness' };

export interface RepairScheduler {
  scheduleRepair(symbols: readonly string[], gap: GapWindow): void;
  stop(): void;
  settle(): Promise<void>;
}

export interface MarketPipelineDeps {
  clock: Clock;
  /** Bus handle scoped to `market-data`. */
  bus: Bus;
  repository: CandleRepository;
  logger: AppLogger;
  /** Omit to disable gap repair (e.g. replay). */
  repairs?: RepairScheduler;
  config?: MarketConfig;
}

export interface MarketPipelineStats {
  ticksAccepted: number;
  ticksWithoutExchangeTime: number;
  ticksDropped: Record<DropReason, number>;
  lateTicks: number;
  ticksOutsideSession: number;
}

/**
 * Market-data module orchestration: raw Kite ticks in, clean candles and feed
 * health out. It owns no trading logic; every output goes through the Bus.
 *
 * Candles are persisted before `candle.closed` is emitted (in order). A
 * persistence failure raises a `system.alert` but still emits the candle, so a
 * database problem cannot silence the trading loop.
 */
export class MarketPipeline {
  private readonly config: MarketConfig;
  private readonly cleaner = new TickCleaner();
  private readonly aggregator: FifteenMinuteAggregator;
  private readonly builder: CandleBuilder;
  private readonly health: FeedHealthMonitor;
  private symbols: readonly string[] = [];
  private connected = false;
  private hasConnected = false;
  private persistChain: Promise<void> = Promise.resolve();
  private counters = emptyCounters();

  constructor(private readonly deps: MarketPipelineDeps) {
    const config = deps.config ?? marketConfig;
    this.config = config;
    this.aggregator = new FifteenMinuteAggregator(config);
    this.builder = new CandleBuilder(
      deps.clock,
      (candle) => this.onFiveMinuteCandle(candle),
      config,
    );
    this.health = new FeedHealthMonitor(
      deps.clock,
      (event) => deps.bus.emit('feed.health', event),
      config,
    );
  }

  /**
   * Starts a trading day for `symbols`. When started after the open, the
   * partial first candles are flagged incomplete and a catch-up repair from
   * the session open is scheduled.
   */
  start(symbols: readonly string[]): void {
    this.halt();
    this.symbols = [...symbols];
    this.connected = false;
    this.hasConnected = false;
    this.counters = emptyCounters();
    this.cleaner.reset();
    this.builder.start(this.symbols);
    this.health.start(this.symbols);

    const now = this.deps.clock.now();
    const { open, close } = sessionFor(now, this.config);
    if (now.getTime() > open.getTime() && now.getTime() < close.getTime()) {
      this.builder.markIncompleteThrough(now);
      this.deps.repairs?.scheduleRepair(this.symbols, { from: open, to: now });
    }
  }

  /** Stops timers and waits for candles already queued to be persisted. */
  async stop(): Promise<void> {
    this.halt();
    await this.persistChain;
  }

  private halt(): void {
    this.builder.stop();
    this.health.stop();
    this.deps.repairs?.stop();
  }

  /** Resolves when every candle closed so far has been persisted and emitted. */
  async settle(): Promise<void> {
    await this.persistChain;
  }

  stats(): MarketPipelineStats {
    const builder = this.builder.stats();
    return {
      ...this.counters,
      ticksDropped: { ...this.counters.ticksDropped },
      lateTicks: builder.lateTicks,
      ticksOutsideSession: builder.outsideSessionTicks,
    };
  }

  handleEvent(event: PipelineInput): void {
    if (event.type === 'status') this.onStatus(event.status);
    else if (event.type === 'tick') this.onTick(event);
  }

  private onTick(event: KiteTickEvent): void {
    const tick = toNormalizedTick(event);
    if (!tick) {
      this.counters.ticksWithoutExchangeTime += 1;
      return;
    }
    const cleaned = this.cleaner.clean(tick);
    if (!cleaned.ok) {
      this.counters.ticksDropped[cleaned.reason] += 1;
      return;
    }
    this.counters.ticksAccepted += 1;
    this.health.onTick(tick.symbol);
    this.deps.bus.emit('tick', cleaned.tick);
    this.builder.ingest(cleaned.tick, cleaned.volumeDelta);
  }

  private onStatus(status: string): void {
    const connected = status === 'connected';
    if (connected === this.connected) return;
    this.connected = connected;
    this.health.onSocketState(connected);
    const now = this.deps.clock.now();

    if (!connected) {
      if (this.hasConnected) this.builder.markFeedDown(now);
      return;
    }
    this.hasConnected = true;
    const gap = this.builder.markFeedUp(now);
    if (!gap) return;
    this.alert(
      'warn',
      `Market feed gap ${gap.from.toISOString()} to ${gap.to.toISOString()}; candles will be repaired`,
    );
    this.deps.repairs?.scheduleRepair(this.symbols, gap);
  }

  private onFiveMinuteCandle(candle: Candle): void {
    this.publishCandle(candle);
    const fifteen = this.aggregator.add(candle);
    if (fifteen) this.publishCandle(fifteen);
  }

  private publishCandle(candle: Candle): void {
    this.persistChain = this.persistChain.then(async () => {
      try {
        await this.deps.repository.upsert([candle]);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        this.deps.logger.error('Candle persistence failed', {
          symbol: candle.symbol,
          timeframe: candle.timeframe,
          start: candle.start.toISOString(),
          reason,
        });
        this.alert(
          'error',
          `Could not persist ${candle.timeframe} candle for ${candle.symbol}: ${reason}`,
        );
      }
      this.deps.bus.emit('candle.closed', candle);
    });
  }

  private alert(level: AlertLevel, message: string): void {
    this.deps.bus.emit('system.alert', { level, message });
  }
}

function emptyCounters() {
  return {
    ticksAccepted: 0,
    ticksWithoutExchangeTime: 0,
    ticksDropped: { invalid: 0, duplicate: 0, out_of_order: 0 },
  };
}
