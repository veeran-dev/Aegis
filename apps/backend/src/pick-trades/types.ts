import type { Side } from '../types/core';
import type { NewsImpact } from '../types/news';

export type PickTradeKind = 'INTRADAY' | 'SWING';
export type PickTradeStatus = 'WAITING' | 'OPEN' | 'CLOSED' | 'SKIPPED';
export type PickExitReason =
  | 'TARGET'
  | 'STOP'
  | 'TIME'
  | 'KILL_SWITCH'
  /** Strong news against the trade (PICKS_NEWS_EXIT). */
  | 'NEWS'
  /** Aegis was not running when it should have ended. */
  | 'NOT_WATCHED';

/** A chosen pick as saved the evening before. */
export interface PlannedPick {
  tradeDate: string;
  symbol: string;
  company: string;
  industry: string;
  place: number;
  kind: PickTradeKind;
  side: Side;
  plannedQuantity: number;
  stopPct: number;
  targetPct: number;
}

/** A scored filing about the stock, as saved with the trade. */
export interface PickNews {
  id: string;
  /** ISO time of publication. */
  at: string;
  impact: NewsImpact;
  /** -1 (very negative) to +1 (very positive). */
  sentiment: number;
  summary: string;
  /** Strong enough, and against the trade, for the news rule to act. */
  against: boolean;
}

/**
 * What the news rule did, or would have done when it is off. Without a price
 * it is about a pick not entered yet: the rule gives it up.
 */
export interface PickNewsRule {
  at: string;
  price?: number;
  /** Result of leaving at that price, after charges. */
  netPnl?: number;
}

/** From when on news about an instrument may have been missed. */
export interface NewsGap {
  instrument: string;
  since: Date;
}

export interface PickTrade extends PlannedPick {
  status: PickTradeStatus;
  quantity?: number;
  entryPrice?: number;
  stopPrice?: number;
  targetPrice?: number;
  enteredAt?: Date;
  exitBy?: string;
  exitPrice?: number;
  exitedAt?: Date;
  exitReason?: PickExitReason;
  /** After the exit, in rupees. */
  grossPnl?: number;
  charges?: number;
  netPnl?: number;
  lastPrice?: number;
  lastAt?: Date;
  closedOn?: string;
  /** Why it is waiting or was given up, or what needs a look. */
  note?: string;
  news?: PickNews[];
  newsRule?: PickNewsRule;
}

/** An entered trade: every entry field is known. */
export type EnteredTrade = PickTrade &
  Required<
    Pick<
      PickTrade,
      | 'quantity'
      | 'entryPrice'
      | 'stopPrice'
      | 'targetPrice'
      | 'enteredAt'
      | 'exitBy'
    >
  >;

export const isEntered = (t: PickTrade): t is EnteredTrade =>
  t.entryPrice !== undefined && t.quantity !== undefined;
export const isOpen = (t: PickTrade): t is EnteredTrade =>
  t.status === 'OPEN' && isEntered(t);

/** The trade as the screens show it; an open one with its running result. */
export interface PickTradeView extends PickTrade {
  instrument: string;
}

export interface PickTradesView {
  enabled: boolean;
  /** News is read and scored at all (needs an API key). */
  newsRead?: boolean;
  /** Strong news against a trade closes it; otherwise it is only noted. */
  newsExit?: boolean;
  newsProblem?: string;
  trades: PickTradeView[];
}
