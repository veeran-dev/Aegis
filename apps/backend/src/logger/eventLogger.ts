import type { AnyEnvelope } from '../bus/envelope';
import type { BusObserver } from '../bus/bus';
import type { BusEventType } from '../bus/events';
import type { Cancel, Clock } from '../clock/clock';
import type { AppLogger } from './appLogger';
import type { EventSink, SpillStore } from './eventSink';

export interface EventLoggerOptions {
  /** Flush when this much time passed since the first buffered event. */
  flushIntervalMs: number;
  /** Flush as soon as this many events are buffered. */
  flushBatchSize: number;
  /** Hard bound on events held in memory; beyond it events are dropped. */
  maxQueuedEvents: number;
  /**
   * Keep only every Nth event of a high-volume type (e.g. `tick`, which is
   * already stored in `market_ticks`). Missing or <= 1 keeps every event.
   */
  sampleEvery: Partial<Record<BusEventType, number>>;
}

export const DEFAULT_EVENT_LOGGER_OPTIONS: EventLoggerOptions = {
  flushIntervalMs: 500,
  flushBatchSize: 200,
  maxQueuedEvents: 10_000,
  sampleEvery: { tick: 100 },
};

export interface EventLoggerStats {
  written: number;
  spilled: number;
  replayed: number;
  dropped: number;
  sampledOut: number;
  queued: number;
}

/**
 * Persists every bus event. It must never block or crash trading: writes are
 * asynchronous and serialised, a failing sink falls back to a local spill file
 * that is replayed once the sink recovers, and memory use is bounded.
 */
export class EventLogger {
  private buffer: AnyEnvelope[] = [];
  private cancelTimer: Cancel | undefined;
  private chain: Promise<void> = Promise.resolve();
  private queued = 0;
  private stopped = false;
  private hasSpill = false;
  private warnedDropping = false;
  private readonly counters = {
    written: 0,
    spilled: 0,
    replayed: 0,
    dropped: 0,
    sampledOut: 0,
  };
  private readonly seenByType = new Map<BusEventType, number>();

  constructor(
    private readonly clock: Clock,
    private readonly sink: EventSink,
    private readonly spill: SpillStore,
    private readonly logger: AppLogger,
    private readonly options: EventLoggerOptions = DEFAULT_EVENT_LOGGER_OPTIONS,
  ) {}

  attach(bus: BusObserver): void {
    bus.onAny((envelope) => this.record(envelope));
  }

  /** Detects a spill file left by a previous run so it gets replayed. */
  async start(): Promise<void> {
    try {
      this.hasSpill = (await this.spill.readAll()).length > 0;
    } catch (error) {
      this.logger.error('Could not read event spill file', {
        reason: describe(error),
      });
    }
    if (this.hasSpill) this.flush();
  }

  stats(): EventLoggerStats {
    return { ...this.counters, queued: this.queued };
  }

  /** Flushes everything buffered and waits for in-flight writes. */
  async stop(): Promise<void> {
    this.stopped = true;
    this.flush();
    await this.chain;
  }

  /** Waits for the writes scheduled so far (used by tests and shutdown). */
  async settle(): Promise<void> {
    this.flush();
    await this.chain;
  }

  /** Buffers one envelope; normally called through `attach`. Never throws. */
  record(envelope: AnyEnvelope): void {
    if (this.stopped) return;
    if (this.isSampledOut(envelope.type)) {
      this.counters.sampledOut += 1;
      return;
    }
    if (this.queued >= this.options.maxQueuedEvents) {
      this.counters.dropped += 1;
      if (!this.warnedDropping) {
        this.warnedDropping = true;
        this.logger.error('Event log queue is full; dropping events');
      }
      return;
    }
    this.queued += 1;
    this.buffer.push(envelope);
    if (this.buffer.length >= this.options.flushBatchSize) {
      this.flush();
      return;
    }
    this.cancelTimer ??= this.clock.after(this.options.flushIntervalMs, () =>
      this.flush(),
    );
  }

  private isSampledOut(type: BusEventType): boolean {
    const every = this.options.sampleEvery[type];
    if (!every || every <= 1) return false;
    const seen = this.seenByType.get(type) ?? 0;
    this.seenByType.set(type, seen + 1);
    return seen % every !== 0;
  }

  private flush(): void {
    this.cancelTimer?.();
    this.cancelTimer = undefined;
    if (this.buffer.length === 0 && !this.hasSpill) return;
    const batch = this.buffer;
    this.buffer = [];
    this.chain = this.chain.then(() => this.persist(batch));
  }

  private async persist(batch: AnyEnvelope[]): Promise<void> {
    try {
      await this.replaySpill();
      await this.sink.writeBatch(batch);
      this.counters.written += batch.length;
    } catch (error) {
      this.logger.warn('Event sink unavailable; spilling to local file', {
        reason: describe(error),
        events: batch.length,
      });
      await this.spillBatch(batch);
    } finally {
      this.queued -= batch.length;
      this.warnedDropping = this.warnedDropping && this.queued > 0;
    }
  }

  private async replaySpill(): Promise<void> {
    if (!this.hasSpill) return;
    const pending = await this.spill.readAll();
    if (pending.length > 0) {
      await this.sink.writeBatch(pending);
      this.counters.replayed += pending.length;
    }
    await this.spill.clear();
    this.hasSpill = false;
  }

  private async spillBatch(batch: AnyEnvelope[]): Promise<void> {
    try {
      await this.spill.append(batch);
      this.hasSpill = true;
      this.counters.spilled += batch.length;
    } catch (error) {
      this.counters.dropped += batch.length;
      this.logger.error('Event spill failed; events were lost', {
        reason: describe(error),
        events: batch.length,
      });
    }
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
