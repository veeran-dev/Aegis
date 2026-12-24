import type { NewsImpact } from '../types/news';
import type { FeedState } from '../types/core';

/** Market data the risk checks need for one symbol. Missing fields fail safe. */
export interface Quote {
  ltp: number;
  bestBid?: number;
  bestAsk?: number;
  upperCircuit?: number;
  lowerCircuit?: number;
  /** Quantity visible on the buy / sell side of the order book. */
  depthBuyQty?: number;
  depthSellQty?: number;
}

export interface QuoteProvider {
  quote(symbol: string): Quote | undefined;
}

export interface MarginProvider {
  /** Margin available to new orders, from the broker (via Execution). */
  availableMargin(): Promise<number>;
}

/** ASM / GSM surveillance lists, kept current by the owner. */
export interface RestrictedList {
  isRestricted(symbol: string): boolean;
}

/** A news item relevant to the risk checks. */
export interface NewsFlag {
  symbol: string;
  impact: NewsImpact;
  /** -1 (very negative) to +1 (very positive). */
  sentiment: number;
  at: Date;
}

/** Everything the pure checks read besides the signal and the account. */
export interface MarketView {
  now: Date;
  feed: FeedState | undefined;
  quote: Quote | undefined;
  restricted: boolean;
  /** An open or pending stock that would likely fall together with this one. */
  relatedHolding?: { symbol: string; reason: string };
  /** HIGH-impact news for the symbol inside the lookback window. */
  recentNews: readonly NewsFlag[];
}

export interface DailyState {
  /** IST trade date, YYYY-MM-DD. */
  tradeDate: string;
  startingCapital: number;
  realizedPnl: number;
  tradesTaken: number;
  lossesInARow: number;
  killSwitch: boolean;
  killReason?: string;
  killAt?: Date;
}

/** Persists the day's risk state so a restart cannot reset the kill switch. */
export interface DailyStateStore {
  load(tradeDate: string): Promise<DailyState | undefined>;
  save(state: DailyState): Promise<void>;
}
