export type ScanStage = 'PRE_MARKET' | 'PRE_OPEN';

/** Result of a fundamentals check, when one is available. */
export type FundamentalTier = 'PASS' | 'CAUTION' | 'EXCLUDE' | 'UNSCORED';

export interface ScanCandidate {
  symbol: string;
  sector?: string;
  /** Business group (data-ref/groups.json), for the per-group cap. */
  group?: string;
  prevClose?: number;
  /** Previous day's volume / average volume over the lookback. */
  relVolume?: number;
  /** Mean (high - low) / close over the lookback, in percent. */
  avgRangePct?: number;
  /** (pre-open price - previous close) / previous close, in percent. */
  gapPct?: number;
  /** (buy qty - sell qty) / (buy qty + sell qty) in the pre-open book. */
  imbalance?: number;
  newsScore: number;
  fundamentalTier: FundamentalTier;
  /** Set when a hard filter removed the stock. */
  excludedReason?: string;
  /** 0..1; 0 for excluded stocks. */
  score: number;
  /** 1-based position among eligible stocks; undefined when excluded. */
  rank?: number;
  selected: boolean;
  /** Why an eligible stock was not selected (e.g. sector cap). */
  skippedReason?: string;
}

/** The scanner's decision for the day; the latest one replaces earlier ones. */
export interface WatchlistSelection {
  tradeDate: string;
  stage: ScanStage;
  decidedAt: Date;
  selected: string[];
  candidates: ScanCandidate[];
}
