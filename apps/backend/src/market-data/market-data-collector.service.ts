import {
  Injectable,
  Logger,
  OnApplicationShutdown,
  ServiceUnavailableException,
} from '@nestjs/common';
import { KiteStreamService, StreamEvent } from './kite-stream.service';
import { MarketTickStore } from './market-tick.store';

type FreshnessEvent = {
  type: 'freshness';
  instrument: string;
  state: 'unknown' | 'fresh' | 'stale';
};
export type CollectorEvent = StreamEvent | FreshnessEvent;

@Injectable()
export class MarketDataCollector implements OnApplicationShutdown {
  private readonly logger = new Logger(MarketDataCollector.name);
  private readonly listeners = new Set<(event: CollectorEvent) => void>();
  private stopFeed?: () => void;
  private freshnessTimer?: NodeJS.Timeout;
  private queue: Promise<void> = Promise.resolve();
  private pending = 0;
  private failed = false;
  private status = 'idle';
  private generation = 0;
  private lastGap: { detectedAt: string; recoveredAt: string | null } | null =
    null;
  private instruments: string[] = [];
  /** Set by the trading day (today's picks); replaces the env watchlist. */
  private override?: string[];
  private thresholdMs = 60_000;
  private startedAt = 0;
  private readonly lastTicks = new Map<
    string,
    { received: number; exchange: number | null }
  >();
  private readonly freshness = new Map<string, FreshnessEvent['state']>();
  private lifecycle: Promise<void> = Promise.resolve();

  constructor(
    private readonly feed: KiteStreamService,
    private readonly store: MarketTickStore,
  ) {}

  async start(): Promise<void> {
    const operation = this.lifecycle.then(() => this.startCollection());
    this.lifecycle = operation.catch(() => undefined);
    return operation;
  }

  private async startCollection(): Promise<void> {
    await this.stop();
    this.failed = false;
    this.instruments =
      this.override ??
      (process.env.MARKET_DATA_WATCHLIST || 'NSE:TCS')
        .split(',')
        .map((value) => value.trim());
    const seconds = Number(process.env.MARKET_DATA_STALE_SECONDS || '60');
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 86400) {
      throw new Error('MARKET_DATA_STALE_SECONDS must be between 1 and 86400');
    }
    this.thresholdMs = seconds * 1000;
    this.startedAt = Date.now();
    this.lastTicks.clear();
    this.freshness.clear();
    this.lastGap = null;
    this.setStatus('starting');
    try {
      await this.store.ensureReady();
      this.stopFeed = await this.feed.open(
        this.instruments,
        (event) => this.handle(event),
        () => {
          this.stopFeed = undefined;
          this.stopFreshnessTimer();
        },
      );
      this.freshnessTimer = setInterval(() => this.updateFreshness(), 1000);
      this.updateFreshness();
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === 'DATABASE_URL is not configured'
      ) {
        this.logger.error(error.message);
        this.setStatus('start_failed');
        throw new ServiceUnavailableException(error.message);
      }
      this.logger.error(
        'Market data collection failed to start; check database, migration and watchlist.',
      );
      this.setStatus('start_failed');
      throw new ServiceUnavailableException(
        'Kite login succeeded, but market data collection failed to start. Check backend configuration and logs.',
      );
    }
  }

  /**
   * Streams exactly `instruments` from now on (reconnecting the feed). Used
   * by the trading day to follow the scanner's picks.
   */
  async resubscribe(instruments: readonly string[]): Promise<void> {
    const next = [...new Set(instruments.map((value) => value.trim()))];
    if (next.length === 0) throw new Error('No instruments to stream');
    const current = [...this.instruments].sort().join(',');
    if (this.stopFeed && current === [...next].sort().join(',')) return;
    this.override = next;
    this.logger.log(`Streaming ${next.length} instruments: ${next.join(', ')}`);
    await this.start();
  }

  subscribe(listener: (event: CollectorEvent) => void): () => void {
    this.listeners.add(listener);
    listener({ type: 'status', status: this.status });
    for (const [instrument, state] of this.freshness) {
      listener({ type: 'freshness', instrument, state });
    }
    return () => this.listeners.delete(listener);
  }

  getStatus(): {
    status: string;
    watchlist: string[];
    freshness: Record<string, string>;
    live: boolean;
    lastGap: { detectedAt: string; recoveredAt: string | null } | null;
  } {
    return {
      status: this.status,
      watchlist: [...this.instruments],
      freshness: Object.fromEntries(this.freshness),
      live: this.isLive(),
      lastGap: this.lastGap ? { ...this.lastGap } : null,
    };
  }

  private handle(event: StreamEvent): void {
    if (event.type === 'status') {
      this.setStatus(event.status);
      return;
    }
    if (this.failed) return;
    if (this.pending >= 10_000) {
      this.failStorage('Market tick buffer is full; collection stopped.');
      return;
    }
    this.pending += 1;
    const generation = this.generation;
    this.queue = this.queue
      .then(async () => {
        if (this.failed) return;
        await this.store.save(event);
        if (generation === this.generation && this.status === 'connected') {
          this.lastTicks.set(event.instrument, {
            received: Date.parse(event.receivedAt),
            exchange: event.exchangeTimestamp
              ? Date.parse(event.exchangeTimestamp)
              : null,
          });
        }
        this.publish(event);
        this.updateFreshness();
      })
      .catch(() =>
        this.failStorage('Market tick persistence failed; collection stopped.'),
      )
      .finally(() => {
        this.pending -= 1;
      });
  }

  private updateFreshness(): void {
    const now = Date.now();
    for (const instrument of this.instruments) {
      const tick = this.lastTicks.get(instrument);
      let state: FreshnessEvent['state'] = 'unknown';
      if (
        (!tick && now - this.startedAt >= this.thresholdMs) ||
        (tick &&
          (now - tick.received >= this.thresholdMs ||
            (tick.exchange !== null &&
              now - tick.exchange >= this.thresholdMs)))
      ) {
        state = 'stale';
      } else if (
        this.status === 'connected' &&
        tick?.exchange !== null &&
        tick?.exchange !== undefined
      ) {
        state = 'fresh';
      }
      if (this.freshness.get(instrument) !== state) {
        this.freshness.set(instrument, state);
        this.publish({ type: 'freshness', instrument, state });
      }
    }
    if (this.lastGap && !this.lastGap.recoveredAt && this.isLive()) {
      this.lastGap.recoveredAt = new Date(now).toISOString();
    }
  }

  private isLive(): boolean {
    return (
      this.status === 'connected' &&
      this.instruments.length > 0 &&
      this.instruments.every(
        (instrument) => this.freshness.get(instrument) === 'fresh',
      )
    );
  }

  private failStorage(message: string): void {
    if (this.failed) return;
    this.failed = true;
    this.logger.error(message);
    this.stopFeed?.();
    this.stopFeed = undefined;
    this.stopFreshnessTimer();
    this.setStatus('storage_failed');
  }

  private setStatus(status: string): void {
    if (this.status === 'connected' && status !== 'connected') {
      this.lastGap = {
        detectedAt: new Date().toISOString(),
        recoveredAt: null,
      };
    }
    if ((this.status === 'connected') !== (status === 'connected')) {
      this.generation += 1;
      this.lastTicks.clear();
      this.startedAt = Date.now();
    }
    this.status = status;
    this.publish({ type: 'status', status });
    this.updateFreshness();
  }

  private publish(event: CollectorEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        this.listeners.delete(listener);
        this.logger.warn('Market data viewer failed and was removed');
      }
    }
  }

  private stopFreshnessTimer(): void {
    if (this.freshnessTimer) clearInterval(this.freshnessTimer);
    this.freshnessTimer = undefined;
  }

  async stop(): Promise<void> {
    this.stopFeed?.();
    this.stopFeed = undefined;
    this.stopFreshnessTimer();
    this.setStatus('stopped');
    await this.queue;
  }

  async onApplicationShutdown(): Promise<void> {
    await this.lifecycle;
    await this.stop();
    await this.store.close();
  }
}
