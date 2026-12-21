import { deepFreeze } from './deepFreeze';

const tickSizes: Readonly<Record<string, number>> = {};

/**
 * Static reference data the signal engine needs. Maintained by hand; these
 * sit behind provider interfaces so they can be swapped for live sources.
 */
export const instrumentConfig = deepFreeze({
  /** The index used for the market regime. */
  indexSymbol: 'NSE:NIFTY 50',
  /** Per-symbol tick size overrides, e.g. { "NSE:SOMEETF": 0.01 }. */
  tickSizes,
});

export type InstrumentConfig = typeof instrumentConfig;
