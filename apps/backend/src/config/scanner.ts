import { deepFreeze } from './deepFreeze';

/**
 * Pre-market stock selection (README.md section 6). The scanner searches a
 * universe of stocks each morning and picks today's 5-6 to trade; only the
 * picks (and the index) are streamed and traded.
 */
export const scannerConfig = deepFreeze({
  /** false: trade the MARKET_DATA_WATCHLIST stocks every day (no scanning). */
  enabled: true,
  /**
   * Where candidates come from:
   * - NIFTY100: data-ref/ind_nifty100list.csv (NSE's constituents file)
   * - FNO: stocks with futures on NFO, from the Kite instrument list
   * Either falls back to MARKET_DATA_WATCHLIST when unavailable.
   */
  universe: 'NIFTY100' as 'NIFTY100' | 'FNO',
  /** NSE's Nifty 100 constituents CSV, in apps/backend/data-ref/. */
  nifty100File: 'ind_nifty100list.csv',
  /** NSE reviews the index every March and September; warn when older. */
  universeFileMaxAgeDays: 200,
  /** Stocks selected per day. */
  topN: 6,
  /** At most this many selected stocks per sector (data-ref/sectors.json). */
  maxPerSector: 2,
  /** Pre-open is read after price discovery (09:08) and before the open. */
  preOpenAt: '09:12',
  /** Daily candles used for average volume. */
  volumeLookbackDays: 20,
  /** Daily candles used for average range. */
  rangeLookbackDays: 10,
  /** Fewer daily candles than this: excluded (not enough history). */
  minHistoryDays: 10,
  filters: {
    /** No penny stocks. */
    minPrice: 100,
    /** Average daily range below this (percent of close) moves too little intraday. */
    minAvgRangePct: 1.0,
    /** A bigger pre-open gap is an event move; ORB also skips gaps above 2%. */
    maxAbsGapPct: 5,
  },
  /** Score weights; they sum to 1 (README.md section 6.3). */
  weights: {
    relVolume: 0.35,
    gap: 0.25,
    range: 0.2,
    news: 0.2,
  },
  /** Score multiplier for a CAUTION fundamentals tier. */
  cautionScoreFactor: 0.8,
});

export type ScannerConfig = typeof scannerConfig;
