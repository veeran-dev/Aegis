import type { AnyEnvelope, TypedEnvelope } from './envelope';
import type { BusEvents } from './events';

export interface EmitMeta {
  correlationId?: string;
}

export type Handler<K extends keyof BusEvents> = (
  envelope: TypedEnvelope<K>,
) => void | Promise<void>;

/** The only dependency modules have on the messaging infrastructure. */
export interface Bus {
  emit<K extends keyof BusEvents>(
    type: K,
    payload: BusEvents[K],
    meta?: EmitMeta,
  ): void;
  on<K extends keyof BusEvents>(type: K, handler: Handler<K>): void;
}

/** Subscribe-all access, intended for the Logger only. */
export interface BusObserver {
  onAny(handler: (envelope: AnyEnvelope) => void | Promise<void>): void;
}
