/** One share's day, as NSE published it (not adjusted). */
export interface SwingBar {
  symbol: string;
  open: number;
  high: number;
  low: number;
  close: number;
  /** Traded value in rupees. */
  turnover: number;
}

/**
 * RATIO: split or bonus, `factor` = new price / old price.
 * SPLIT: a split whose ratio NSE's text cuts off.
 * VALUE: demerger or rights issue, the size is only visible at the open.
 */
export interface SwingAction {
  symbol: string;
  exDate: string;
  purpose: string;
  kind: 'RATIO' | 'SPLIT' | 'VALUE';
  factor?: number;
}

export interface SymbolRename {
  from: string;
  to: string;
  /** First date with the new symbol. */
  date: string;
}

export interface DailyFile {
  date: string;
  bars: SwingBar[];
  etfs: string[];
  actions: SwingAction[];
}

export interface RankedShare {
  symbol: string;
  rank: number;
  score: number;
  /** Return over the ranking period, e.g. 0.42 = +42%. */
  strength: number;
  close: number;
}

export interface MarketState {
  close: number;
  average: number;
  strong: boolean;
}

export interface Ranking {
  date: string;
  market: MarketState;
  ranked: RankedShare[];
}

export interface Holding {
  symbol: string;
  quantity: number;
  entryDate: string;
  entryPrice: number;
  stop: number;
  /** Rupees paid for the shares, before charges. Never adjusted. */
  cost: number;
  /** Buying charges in rupees. */
  buyCharges: number;
  /** Money received while holding, from fractions and demergers. */
  extraCash: number;
  lastPrice: number;
  /** Date of `lastPrice`. */
  lastTraded: string;
  untradedSessions: number;
  /** Set when a sale could not be filled; retried at each open. */
  sellReason?: ExitReason;
}

export type ExitReason = 'RANK' | 'WEAK_MARKET' | 'STOP';

export interface ClosedTrade {
  symbol: string;
  quantity: number;
  entryDate: string;
  entryPrice: number;
  exitDate: string;
  exitPrice: number;
  reason: ExitReason;
  charges: number;
  netPnl: number;
}

/** What to do at the next open. */
export interface Plan {
  signalDate: string;
  sells: { symbol: string; reason: ExitReason }[];
  buys: string[];
}

export interface AccountState {
  date: string;
  cash: number;
  holdings: Holding[];
  equity: number;
  peak: number;
  buyingPaused: boolean;
  chargesPaid: number;
  plan?: Plan;
  /** Date of the last monthly ranking. */
  lastSignal?: string;
}
