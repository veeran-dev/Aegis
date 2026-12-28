import { deepFreeze } from './deepFreeze';

/**
 * Pre-market stock selection (README.md section 6). The scanner searches a
 * universe of stocks each morning and picks today's stocks to trade; only
 * the picks (and the index) are streamed and traded. Risk limits (open
 * positions, trades per day) do not depend on how many stocks are picked.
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
  /**
   * Switch 1 (off): search the most-traded stocks of the Nifty 500 instead of
   * `universe`. NSE's constituents CSV must be in apps/backend/data-ref/. The
   * first scan each morning downloads daily candles for the whole file, about
   * 3 minutes at Kite's 3 requests per second: start the app by 09:00.
   */
  widerPool: {
    enabled: false as boolean,
    nifty500File: 'ind_nifty500list.csv',
    /** Stocks kept, by average daily turnover (close x volume). */
    stocks: 200,
    turnoverDays: 20,
  },
  /** Stocks selected per day (streamed and evaluated every candle). */
  topN: 20,
  /** Switch 2 (off): select this many stocks per day instead of `topN`. */
  widerWatch: { enabled: false as boolean, topN: 40 },
  /**
   * At most this many selected stocks per sector. Sectors are the Nifty 100
   * file's industries; data-ref/sectors.json overrides them per stock and must
   * use the same names, or the cap counts them as different sectors.
   */
  maxPerSector: 3,
  /**
   * At most this many selected stocks per business group (data-ref/groups.json,
   * optional): group stocks move together on group news, across sectors.
   */
  maxPerGroup: 2,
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
    /**
     * The average daily range must be at least this many times the smallest
     * target the risk limits allow (about 1.07%), or the stock rarely moves
     * enough to cover its charges. Works next to minAvgRangePct.
     */
    minRangeToTarget: 2,
    /**
     * Stored and exchange previous close may differ by this much (percent);
     * more means the history is not adjusted for a split or bonus.
     */
    maxPrevCloseMismatchPct: 5,
    /** A bigger pre-open gap is an event move; ORB also skips gaps above 2%. */
    maxAbsGapPct: 5,
  },
  corporateActions: {
    fetchTimeoutMs: 15_000,
    /** Ex-dates that change the share price basis (dividends do not count). */
    purposes: [
      'split',
      'sub-division',
      'consolidation',
      'bonus',
      'demerger',
      'rights',
    ],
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

/** Stocks to select per day, with the `widerWatch` switch applied. */
export const watchCount = (
  config: Pick<ScannerConfig, 'topN' | 'widerWatch'> = scannerConfig,
): number => (config.widerWatch.enabled ? config.widerWatch.topN : config.topN);
