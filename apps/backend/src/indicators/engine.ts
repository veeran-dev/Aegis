import type { Bus } from '../bus/bus';
import type { Clock } from '../clock/clock';
import { istDate } from '../clock/ist';
import { marketConfig, type MarketConfig } from '../config/market';
import type { CandleReader } from '../market-data/candleRepository';
import type { AppLogger } from '../logger/appLogger';
import type { Candle } from '../types/candle';
import type { IntradayTimeframe } from '../types/core';
import type { IndicatorSnapshot } from '../types/indicators';
import { IndicatorSet } from './indicatorSet';
import { VolumeProfile } from './volumeProfile';
import { rules } from '../config/rules';
import type { SnapshotStore } from './snapshotStore';

const TIMEFRAMES: readonly IntradayTimeframe[] = ['5m', '15m'];
const DAY_MS = 86_400_000;
/**
 * Calendar days scanned for previous trading days: the indicator seed days and
 * the volume-profile sessions, with room for weekends and holidays.
 */
const SEED_LOOKBACK_DAYS = 21;

export interface IndicatorEngineDeps {
  clock: Clock;
  /** Bus handle scoped to `indicators`. */
  bus: Bus;
  /** Read-only view of the candles owned by Market data. */
  reader: CandleReader;
  store: SnapshotStore;
  logger: AppLogger;
  config?: MarketConfig;
}

interface Track {
  set: IndicatorSet;
  history: IndicatorSnapshot[];
  /** Start of the last candle applied; older or equal candles are ignored. */
  lastStart: number;
}

interface Built {
  track: Track;
  /** Every snapshot computed (seed days first), for re-emission after a repair. */
  snapshots: IndicatorSnapshot[];
}

/**
 * Keeps incremental indicator state per symbol and timeframe, advanced only by
 * closed candles. State is seeded from the previous trading days so indicators
 * are `ready` at the 09:15 open. A repaired window triggers a rebuild and the
 * affected snapshots are re-emitted.
 *
 * All work runs on one serial queue, so events that arrive while seeding or
 * rebuilding are processed in order afterwards.
 */
export class IndicatorEngine {
  private readonly config: MarketConfig;
  private readonly tracks = new Map<string, Track>();
  private symbols = new Set<string>();
  private chain: Promise<void> = Promise.resolve();
  private subscribed = false;

  constructor(private readonly deps: IndicatorEngineDeps) {
    this.config = deps.config ?? marketConfig;
  }

  /** Subscribes to candle events and seeds state for `symbols`. */
  start(symbols: readonly string[]): Promise<void> {
    this.symbols = new Set(symbols);
    this.tracks.clear();
    if (!this.subscribed) {
      this.subscribed = true;
      this.deps.bus.on('candle.closed', (event) =>
        this.enqueue(() => this.onClosed(event.payload)),
      );
      this.deps.bus.on('candle.repaired', (event) =>
        this.enqueue(() =>
          this.onRepaired(event.payload.symbol, event.payload.from),
        ),
      );
    }
    return this.enqueue(() => this.seed());
  }

  /** Resolves when all queued work has finished. */
  settle(): Promise<void> {
    return this.chain;
  }

  /** The only read API: the last `n` snapshots, oldest first. */
  getHistory(
    symbol: string,
    timeframe: IntradayTimeframe,
    n: number,
  ): IndicatorSnapshot[] {
    const history = this.tracks.get(keyOf(symbol, timeframe))?.history ?? [];
    return n >= history.length ? [...history] : history.slice(-n);
  }

  private enqueue(work: () => Promise<void>): Promise<void> {
    const run = this.chain.then(work).catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error);
      this.deps.logger.error('Indicator engine task failed', { reason });
      this.deps.bus.emit('system.alert', {
        level: 'error',
        message: `Indicator engine task failed: ${reason}`,
      });
    });
    this.chain = run;
    return run;
  }

  private async seed(): Promise<void> {
    for (const symbol of this.symbols) {
      for (const timeframe of TIMEFRAMES) {
        const { track } = await this.build(symbol, timeframe);
        this.tracks.set(keyOf(symbol, timeframe), track);
      }
    }
  }

  private async onClosed(candle: Candle): Promise<void> {
    if (!this.symbols.has(candle.symbol)) return;
    const track = this.tracks.get(keyOf(candle.symbol, candle.timeframe));
    if (!track || candle.start.getTime() <= track.lastStart) return;

    const snapshot = track.set.update(candle);
    track.lastStart = candle.start.getTime();
    this.remember(track, snapshot);
    await this.publish([snapshot]);
  }

  private async onRepaired(symbol: string, from: Date): Promise<void> {
    if (!this.symbols.has(symbol)) return;
    for (const timeframe of TIMEFRAMES) {
      const { track, snapshots } = await this.build(symbol, timeframe);
      this.tracks.set(keyOf(symbol, timeframe), track);
      await this.publish(
        snapshots.filter((s) => s.ts.getTime() > from.getTime()),
      );
    }
  }

  /** Recomputes state from the stored candles (previous days plus today). */
  private async build(
    symbol: string,
    timeframe: IntradayTimeframe,
  ): Promise<Built> {
    const now = this.deps.clock.now();
    const candles = await this.deps.reader.readRange(
      symbol,
      timeframe,
      new Date(now.getTime() - SEED_LOOKBACK_DAYS * DAY_MS),
      now,
    );
    const today = istDate(now);
    const previousDays = [
      ...new Set(candles.map((c) => istDate(c.start)).filter((d) => d < today)),
    ]
      .sort()
      .slice(-this.config.indicators.seedDays);
    const wanted = new Set([...previousDays, today]);

    // Usual volume per slot from earlier sessions only: no look-ahead.
    const profile = VolumeProfile.build(
      candles,
      today,
      this.config.indicators.volumeProfileSessions,
    );
    const set = new IndicatorSet(symbol, timeframe, rules, profile);
    const track: Track = {
      set,
      history: [],
      lastStart: Number.NEGATIVE_INFINITY,
    };
    const snapshots: IndicatorSnapshot[] = [];
    for (const candle of candles) {
      if (!wanted.has(istDate(candle.start))) continue;
      const snapshot = set.update(candle);
      track.lastStart = candle.start.getTime();
      snapshots.push(snapshot);
      this.remember(track, snapshot);
    }
    return { track, snapshots };
  }

  private remember(track: Track, snapshot: IndicatorSnapshot): void {
    track.history.push(snapshot);
    const excess = track.history.length - this.config.indicators.historySize;
    if (excess > 0) track.history.splice(0, excess);
  }

  /** Persists then emits, in order. A storage failure alerts but still emits. */
  private async publish(
    snapshots: readonly IndicatorSnapshot[],
  ): Promise<void> {
    if (snapshots.length === 0) return;
    try {
      await this.deps.store.upsert(snapshots);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.deps.logger.error('Indicator snapshot persistence failed', {
        reason,
      });
      this.deps.bus.emit('system.alert', {
        level: 'error',
        message: `Could not persist indicator snapshots: ${reason}`,
      });
    }
    for (const snapshot of snapshots) {
      this.deps.bus.emit('indicators.updated', snapshot);
    }
  }
}

function keyOf(symbol: string, timeframe: IntradayTimeframe): string {
  return `${symbol}|${timeframe}`;
}
