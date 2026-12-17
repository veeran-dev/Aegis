import type { ModuleName, TradingMode } from '../types/core';
import type { BusEvents } from './events';

export interface EventEnvelope<T, K extends keyof BusEvents = keyof BusEvents> {
  /** UUID v7 (time-ordered). */
  id: string;
  type: K;
  /** ISO time from the injected Clock, with the IST offset. */
  ts: string;
  source: ModuleName;
  mode: TradingMode;
  /** e.g. signalId, carried through risk -> orders -> position. */
  correlationId?: string;
  payload: T;
}

export type TypedEnvelope<K extends keyof BusEvents> = EventEnvelope<
  BusEvents[K],
  K
>;

/** Union of every concrete envelope, for subscribers that observe all events. */
export type AnyEnvelope = {
  [K in keyof BusEvents]: TypedEnvelope<K>;
}[keyof BusEvents];
