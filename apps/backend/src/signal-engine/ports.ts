import type { ScheduledEvent } from '../config/referenceData';
import type { IntradayTimeframe } from '../types/core';
import type { IndicatorSnapshot } from '../types/indicators';

export interface TickSizeProvider {
  tickSize(symbol: string): number;
}

export interface SectorProvider {
  /** Undefined when the sector of a symbol is not known. */
  sectorOf(symbol: string): string | undefined;
}

export interface EventCalendar {
  /** The first scheduled event starting within `minutes` after `now`, if any. */
  eventWithin(
    now: Date,
    minutes: number,
    symbol: string,
  ): ScheduledEvent | undefined;
}

/** Read API of the News module. */
export interface NewsScoreProvider {
  /** Effective news score of `symbol` at `at`, in [-1, 1]. */
  effectiveScore(symbol: string, at: Date): number;
}

/** Read API of the Indicators module. */
export interface IndicatorHistory {
  getHistory(
    symbol: string,
    timeframe: IntradayTimeframe,
    n: number,
  ): IndicatorSnapshot[];
}
