import type { FeedHealthEvent } from '../bus/events';
import type { Cancel, Clock } from '../clock/clock';
import { marketConfig, type MarketConfig } from '../config/market';
import type { FeedState } from '../types/core';

/**
 * Tracks socket state and per-symbol tick recency and publishes `feed.health`
 * on every change and periodically.
 *
 * DOWN: the socket is not connected (every symbol is untrusted).
 * DEGRADED: connected, but some symbols had no tick for `staleAfterMs`
 *   (measured from the later of their last tick and the last (re)connect).
 * HEALTHY: connected and every symbol is fresh.
 */
export class FeedHealthMonitor {
  private symbols: readonly string[] = [];
  private connected = false;
  private connectedAt = 0;
  private readonly lastTick = new Map<string, number>();
  private last: FeedHealthEvent | undefined;
  private cancelInterval: Cancel | undefined;

  constructor(
    private readonly clock: Clock,
    private readonly publish: (event: FeedHealthEvent) => void,
    private readonly config: MarketConfig = marketConfig,
  ) {}

  start(symbols: readonly string[]): void {
    this.stop();
    this.symbols = [...symbols];
    this.connected = false;
    this.lastTick.clear();
    this.last = undefined;
    this.evaluate(true);
    this.cancelInterval = this.clock.every(
      this.config.feed.publishIntervalMs,
      () => this.evaluate(true),
    );
  }

  stop(): void {
    this.cancelInterval?.();
    this.cancelInterval = undefined;
  }

  onSocketState(connected: boolean): void {
    if (connected === this.connected) return;
    this.connected = connected;
    if (connected) this.connectedAt = this.clock.now().getTime();
    this.evaluate(false);
  }

  onTick(symbol: string): void {
    this.lastTick.set(symbol, this.clock.now().getTime());
  }

  /** Current state without publishing (for health endpoints). */
  snapshot(): FeedHealthEvent {
    return this.compute();
  }

  private evaluate(force: boolean): void {
    const next = this.compute();
    if (
      !force &&
      this.last &&
      this.last.state === next.state &&
      sameList(this.last.staleSymbols, next.staleSymbols)
    ) {
      return;
    }
    this.last = next;
    this.publish(next);
  }

  private compute(): FeedHealthEvent {
    if (!this.connected) {
      return { state: 'DOWN', staleSymbols: [...this.symbols] };
    }
    const now = this.clock.now().getTime();
    const staleSymbols = this.symbols.filter((symbol) => {
      const reference = Math.max(
        this.lastTick.get(symbol) ?? 0,
        this.connectedAt,
      );
      return now - reference >= this.config.feed.staleAfterMs;
    });
    const state: FeedState = staleSymbols.length > 0 ? 'DEGRADED' : 'HEALTHY';
    return { state, staleSymbols };
  }
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}
