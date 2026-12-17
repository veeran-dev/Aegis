import { v7 as uuidv7 } from 'uuid';
import { formatIst } from '../clock/ist';
import type { Clock } from '../clock/clock';
import type { AppLogger } from '../logger/appLogger';
import type { ModuleName, TradingMode } from '../types/core';
import type { Bus, BusObserver, EmitMeta, Handler } from './bus';
import type { AnyEnvelope, TypedEnvelope } from './envelope';
import type { BusEvents } from './events';

type AnyHandler = (envelope: AnyEnvelope) => void | Promise<void>;
type ErasedHandler = (envelope: never) => void | Promise<void>;

// Handlers are typed `void | Promise<void>` but may return any value at runtime.
function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'then' in value &&
    typeof value.then === 'function'
  );
}

interface Subscriber {
  describe: string;
  run: (envelope: AnyEnvelope) => void | Promise<void>;
}

/**
 * Single-process typed bus.
 *
 * Delivery is FIFO and deterministic: an event emitted from inside a handler is
 * queued and delivered after the current event reached all its subscribers.
 * Handler failures are isolated, logged, and reported as `system.alert`.
 */
export class InProcessBus implements BusObserver {
  private readonly handlers = new Map<keyof BusEvents, Subscriber[]>();
  private readonly observers: Subscriber[] = [];
  private readonly queue: AnyEnvelope[] = [];
  private draining = false;

  constructor(
    private readonly clock: Clock,
    private readonly mode: TradingMode,
    private readonly logger: AppLogger,
  ) {}

  /** Returns a bus handle whose emitted envelopes carry `source`. */
  forModule(source: ModuleName): Bus {
    return {
      emit: (type, payload, meta) => this.publish(source, type, payload, meta),
      on: (type, handler) => this.subscribe(type, handler, source),
    };
  }

  onAny(handler: AnyHandler): void {
    this.observers.push({ describe: 'observer', run: handler });
  }

  private subscribe<K extends keyof BusEvents>(
    type: K,
    handler: Handler<K>,
    subscriber: ModuleName,
  ): void {
    const list = this.handlers.get(type) ?? [];
    list.push({
      describe: `${subscriber}:${type}`,
      run: (envelope) => (handler as ErasedHandler)(envelope as never),
    });
    this.handlers.set(type, list);
  }

  private publish<K extends keyof BusEvents>(
    source: ModuleName,
    type: K,
    payload: BusEvents[K],
    meta?: EmitMeta,
  ): void {
    const envelope: TypedEnvelope<K> = {
      id: uuidv7(),
      type,
      ts: formatIst(this.clock.now()),
      source,
      mode: this.mode,
      payload,
      ...(meta?.correlationId ? { correlationId: meta.correlationId } : {}),
    };
    // The union is distributive over K; a single concrete envelope is valid.
    this.queue.push(envelope as AnyEnvelope);
    this.drain();
  }

  private drain(): void {
    if (this.draining) return;
    this.draining = true;
    try {
      for (let next = this.queue.shift(); next; next = this.queue.shift()) {
        this.deliver(next);
      }
    } finally {
      this.draining = false;
    }
  }

  private deliver(envelope: AnyEnvelope): void {
    const subscribers = [
      ...this.observers,
      ...(this.handlers.get(envelope.type) ?? []),
    ];
    for (const subscriber of subscribers) {
      try {
        const result: unknown = subscriber.run(envelope);
        if (isPromiseLike(result)) {
          result.then(undefined, (error: unknown) =>
            this.handleFailure(subscriber, envelope, error),
          );
        }
      } catch (error) {
        this.handleFailure(subscriber, envelope, error);
      }
    }
  }

  private handleFailure(
    subscriber: Subscriber,
    envelope: AnyEnvelope,
    error: unknown,
  ): void {
    const reason = error instanceof Error ? error.message : String(error);
    this.logger.error('Event handler failed', {
      handler: subscriber.describe,
      eventType: envelope.type,
      eventId: envelope.id,
      correlationId: envelope.correlationId,
      reason,
    });
    // A failing alert handler must not trigger another alert (no loops).
    if (envelope.type === 'system.alert') return;
    this.publish('orchestrator', 'system.alert', {
      level: 'error',
      message: `Handler ${subscriber.describe} failed on ${envelope.type}: ${reason}`,
    });
  }
}
