import { deepFreeze } from './deepFreeze';

/** Calendar entry for G7 (scheduled market-moving events). */
export interface ScheduledEvent {
  name: string;
  /** ISO-8601 instant with offset, e.g. "2026-12-04T10:00:00+05:30". */
  at: string;
}

const tickSizes: Readonly<Record<string, number>> = {};
const sectors: Readonly<Record<string, string>> = {};
const events: readonly ScheduledEvent[] = [];

/**
 * Static reference data the signal engine needs. Maintained by hand; these
 * sit behind provider interfaces so they can be swapped for live sources.
 */
export const instrumentConfig = deepFreeze({
  /** The index used for the market regime. */
  indexSymbol: 'NSE:NIFTY 50',
  /** NSE equity tick size unless overridden in `tickSizes`. */
  defaultTickSize: 0.05,
  /** Per-symbol tick size overrides, e.g. { "NSE:SOMEETF": 0.01 }. */
  tickSizes,
  /** Symbol to sector, e.g. { "NSE:TCS": "IT", "NSE:INFY": "IT" } (rule F6). */
  sectors,
  /** Scheduled events such as RBI policy or budget speech (rule G7). */
  events,
});

export type InstrumentConfig = typeof instrumentConfig;
