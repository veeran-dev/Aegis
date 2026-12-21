import type { FundamentalTier } from '../types/scanner';

export interface PreOpenQuote {
  /** Pre-open discovered price (after 09:08) or the live price later. */
  lastPrice: number;
  /** Previous session's close, as reported by the exchange. */
  prevClose?: number;
  buyQty?: number;
  sellQty?: number;
}

/** Pre-open prices (the Kite quote API in production). */
export interface PreOpenSource {
  preOpenQuotes(
    symbols: readonly string[],
  ): Promise<Record<string, PreOpenQuote>>;
}

/** Fundamentals tier per stock; not wired yet, so stocks are UNSCORED. */
export interface FundamentalGate {
  tierFor(symbol: string): Promise<FundamentalTier>;
}

export interface NewsScores {
  effectiveScore(symbol: string, at: Date): number;
}

/** Subscribes the live market-data feed to exactly these instruments. */
export interface FeedControl {
  subscribe(symbols: readonly string[]): Promise<void>;
}
