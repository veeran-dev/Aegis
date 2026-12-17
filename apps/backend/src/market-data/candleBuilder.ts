import type { Cancel, Clock } from '../clock/clock';
import { marketConfig, type MarketConfig } from '../config/market';
import type { Candle } from '../types/candle';
import type { NormalizedTick } from '../types/tick';
import { bucketStartFor, sessionFor } from './sessionBuckets';

const MINUTE_MS = 60_000;

interface OpenBucket {
  start: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  vwapNumerator: number;
  tickCount: number;
  dirty: boolean;
}

interface SymbolState {
  open?: OpenBucket;
  lastClose?: number;
  lastClosedStart?: number;
  /** Highest/lowest exchange-reported session extremes seen so far today. */
  seenDayHigh?: number;
  seenDayLow?: number;
}

export interface GapWindow {
  from: Date;
  to: Date;
}

export interface CandleBuilderStats {
  lateTicks: number;
  outsideSessionTicks: number;
}

/**
 * Builds 5-minute candles from cleaned ticks. Pure logic: time comes from the
 * injected Clock and candles leave through the `onClosed` callback.
 *
 * A candle closes when a tick lands in a later bucket, or when the clock
 * reaches `bucketEnd + closeGraceMs`, whichever comes first, so it is emitted
 * exactly once. Buckets with no ticks become flat zero-volume candles as long
 * as the symbol has a previous close. Candles that overlap a feed gap are
 * flagged `dirty` until a repair replaces them.
 */
export class CandleBuilder {
  private readonly states = new Map<string, SymbolState>();
  private readonly bucketMinutes: number;
  private readonly bucketMs: number;
  private feedDown = false;
  private gapStartedAt: Date | undefined;
  private dirtyThroughStart = Number.NEGATIVE_INFINITY;
  private cancelTimer: Cancel | undefined;
  private counters: CandleBuilderStats = {
    lateTicks: 0,
    outsideSessionTicks: 0,
  };

  constructor(
    private readonly clock: Clock,
    private readonly onClosed: (candle: Candle) => void,
    private readonly config: MarketConfig = marketConfig,
  ) {
    this.bucketMinutes = config.candle.bucketMinutes;
    this.bucketMs = this.bucketMinutes * MINUTE_MS;
  }

  /** Starts a trading day: clears state and arms the close timer. */
  start(symbols: readonly string[]): void {
    this.stop();
    this.states.clear();
    this.feedDown = false;
    this.gapStartedAt = undefined;
    this.dirtyThroughStart = Number.NEGATIVE_INFINITY;
    this.counters = { lateTicks: 0, outsideSessionTicks: 0 };
    for (const symbol of symbols) this.states.set(symbol, {});
    this.scheduleNextClose();
  }

  stop(): void {
    this.cancelTimer?.();
    this.cancelTimer = undefined;
  }

  stats(): CandleBuilderStats {
    return { ...this.counters };
  }

  ingest(tick: NormalizedTick, volumeDelta: number): void {
    const state = this.stateFor(tick.symbol);
    const extremes = this.trackExtremes(state, tick);
    const start = bucketStartFor(
      tick.ts,
      this.bucketMinutes,
      this.config,
    )?.getTime();
    if (start === undefined) {
      this.counters.outsideSessionTicks += 1;
      return;
    }

    if (state.lastClosedStart !== undefined && start <= state.lastClosedStart) {
      this.counters.lateTicks += 1;
      return;
    }

    this.closeBefore(tick.symbol, state, start);
    state.open ??= this.openBucket(tick, start);
    const bucket = state.open;
    bucket.high = Math.max(bucket.high, tick.price, extremes.high);
    bucket.low = Math.min(bucket.low, tick.price, extremes.low);
    bucket.close = tick.price;
    bucket.volume += volumeDelta;
    bucket.vwapNumerator += tick.price * volumeDelta;
    bucket.tickCount += 1;
  }

  /**
   * The exchange's running day high/low moves even when no tick carried the
   * extreme price. A new extreme means the price touched it inside this tick's
   * bucket, so the candle high/low is widened to it. Returns neutral values
   * (-Infinity / +Infinity) when nothing was raised.
   */
  private trackExtremes(
    state: SymbolState,
    tick: NormalizedTick,
  ): { high: number; low: number } {
    let high = Number.NEGATIVE_INFINITY;
    let low = Number.POSITIVE_INFINITY;
    if (tick.dayHigh !== undefined) {
      if (state.seenDayHigh !== undefined && tick.dayHigh > state.seenDayHigh) {
        high = tick.dayHigh;
      }
      state.seenDayHigh = Math.max(
        state.seenDayHigh ?? Number.NEGATIVE_INFINITY,
        tick.dayHigh,
      );
    }
    if (tick.dayLow !== undefined) {
      if (state.seenDayLow !== undefined && tick.dayLow < state.seenDayLow) {
        low = tick.dayLow;
      }
      state.seenDayLow = Math.min(
        state.seenDayLow ?? Number.POSITIVE_INFINITY,
        tick.dayLow,
      );
    }
    return { high, low };
  }

  /** The opening bucket uses the exchange's official open when available. */
  private openBucket(tick: NormalizedTick, start: number): OpenBucket {
    const isSessionOpen =
      start === sessionFor(tick.ts, this.config).open.getTime();
    const open =
      isSessionOpen && tick.dayOpen !== undefined ? tick.dayOpen : tick.price;
    return {
      start,
      open,
      high: open,
      low: open,
      close: tick.price,
      volume: 0,
      vwapNumerator: 0,
      tickCount: 0,
      dirty: this.feedDown,
    };
  }

  /** The feed dropped: open buckets and any candle closed during the gap are dirty. */
  markFeedDown(at: Date): void {
    if (this.feedDown) return;
    this.feedDown = true;
    this.gapStartedAt = at;
    for (const state of this.states.values()) {
      if (state.open) state.open.dirty = true;
    }
  }

  /** The feed is back. Returns the gap that needs a repair. */
  markFeedUp(at: Date): GapWindow | null {
    if (!this.feedDown || !this.gapStartedAt) return null;
    const gap = { from: this.gapStartedAt, to: at };
    this.feedDown = false;
    this.gapStartedAt = undefined;
    this.markIncompleteThrough(at);
    return gap;
  }

  /**
   * Flags the bucket containing `at` (and everything before it) as built from
   * incomplete data, e.g. after a late start. Later buckets stay clean.
   */
  markIncompleteThrough(at: Date): void {
    const start =
      bucketStartFor(at, this.bucketMinutes, this.config)?.getTime() ??
      at.getTime();
    this.dirtyThroughStart = Math.max(this.dirtyThroughStart, start);
  }

  private stateFor(symbol: string): SymbolState {
    let state = this.states.get(symbol);
    if (!state) {
      state = {};
      this.states.set(symbol, state);
    }
    return state;
  }

  /** Emits every bucket of `symbol` that starts before `targetStart`. */
  private closeBefore(
    symbol: string,
    state: SymbolState,
    targetStart: number,
  ): void {
    if (state.open && state.open.start < targetStart) {
      this.emit(symbol, state, state.open);
      state.open = undefined;
    }
    if (state.lastClose === undefined || state.lastClosedStart === undefined) {
      return;
    }
    for (
      let start = state.lastClosedStart + this.bucketMs;
      start < targetStart;
      start += this.bucketMs
    ) {
      this.emit(symbol, state, {
        start,
        open: state.lastClose,
        high: state.lastClose,
        low: state.lastClose,
        close: state.lastClose,
        volume: 0,
        vwapNumerator: 0,
        tickCount: 0,
        dirty: false,
      });
    }
  }

  private emit(symbol: string, state: SymbolState, bucket: OpenBucket): void {
    state.lastClosedStart = bucket.start;
    state.lastClose = bucket.close;
    this.onClosed({
      symbol,
      timeframe: '5m',
      start: new Date(bucket.start),
      end: new Date(bucket.start + this.bucketMs),
      open: bucket.open,
      high: bucket.high,
      low: bucket.low,
      close: bucket.close,
      volume: bucket.volume,
      vwapNumerator: bucket.vwapNumerator,
      tickCount: bucket.tickCount,
      dirty:
        bucket.dirty || this.feedDown || bucket.start <= this.dirtyThroughStart,
      source: 'live',
    });
  }

  private scheduleNextClose(): void {
    const now = this.clock.now();
    const { open, close } = sessionFor(now, this.config);
    const grace = this.config.candle.closeGraceMs;
    const elapsed = now.getTime() - grace - open.getTime();
    const index = Math.max(1, Math.floor(elapsed / this.bucketMs) + 1);
    const boundary = open.getTime() + index * this.bucketMs;
    if (boundary > close.getTime()) return;

    this.cancelTimer = this.clock.after(
      Math.max(0, boundary + grace - now.getTime()),
      () => {
        for (const [symbol, state] of this.states) {
          this.closeBefore(symbol, state, boundary);
        }
        this.scheduleNextClose();
      },
    );
  }
}
