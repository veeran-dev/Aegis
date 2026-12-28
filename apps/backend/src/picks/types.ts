import type { Side } from '../types/core';

export const PICK_KINDS = ['INTRADAY', 'SWING'] as const;
export type PickKind = (typeof PICK_KINDS)[number];

/** One share's prices on the shared list of sessions, split-adjusted; NaN = did not trade. */
export interface ShareHistory {
  symbol: string;
  open: Float64Array;
  high: Float64Array;
  low: Float64Array;
  close: Float64Array;
  turnover: Float64Array;
  /** Average true range of 14 sessions. */
  atr: Float64Array;
  /** Real (unadjusted) close of the last session; NaN if it did not trade. */
  lastClose: number;
}

export interface PriceBook {
  dates: string[];
  shares: ShareHistory[];
  market: ShareHistory;
  industry: ReadonlyMap<string, string>;
  /** Per session: +1 when the market closed above its average, else -1. */
  regime: Int8Array;
}

export type Outcome = 'TARGET' | 'STOP' | 'TIME';

export interface TradeResult {
  outcome: Outcome;
  /** Move from entry to exit in the trade's direction, percent, before costs. */
  movePct: number;
  /** Sessions from entry to exit, 1 = the entry day. */
  sessions: number;
}

export interface TargetRecord {
  /** Target distance as a multiple of the stop. */
  multiple: number;
  /** Similar picks measured. */
  count: number;
  targetRate: number;
  stopRate: number;
  /** Average result after costs, percent of the money used. */
  meanNetPct: number;
  /** Half of the similar picks moved at least this far their way, in ATR. */
  likelyAtr: number;
}

export interface KindModel {
  kind: PickKind;
  weights: number[];
  rows: number;
  record: TargetRecord;
}

export interface Driver {
  name: FeatureName;
  /** Rank in the pool, -1 lowest to +1 highest. */
  value: number;
  effect: number;
}

export interface Prediction {
  symbol: string;
  kind: PickKind;
  side: Side;
  close: number;
  atrPct: number;
  /** Expected move in the trade's direction against the average stock, percent. */
  predictedPct: number;
  /** The same after the usual costs of this kind. */
  predictedNetPct: number;
  stopPct: number;
  targetPct: number;
  /** Move that about half of the similar picks reached, percent. */
  likelyPct: number;
  record: TargetRecord;
  /** What pushed the prediction most, strongest first. */
  drivers: Driver[];
}

export const FEATURES = [
  'move1',
  'move5',
  'move20',
  'strength126',
  'above50',
  'closeInRange',
  'volume',
  'fromHigh20',
  'fromHigh250',
  'dailyRange',
  'industry5',
  'move5InRegime',
  'strengthInRegime',
] as const;
export type FeatureName = (typeof FEATURES)[number];

export interface NewsItem {
  subject: string;
  text: string;
  publishedAt: string;
}

export interface Fundamentals {
  /** 0 to 100; null when it cannot be scored. */
  score: number | null;
  note: string | null;
  facts: { name: string; value: number | null; passed: boolean | null }[];
  /** Day DalalOS was asked, IST. */
  asOf?: string;
  /** Why there is nothing here. */
  missing?: 'RATE_LIMITED' | 'CREDITS_USED' | 'FAILED';
}

export type AiVerdict = 'AGREE' | 'CAUTION' | 'AVOID';

export interface AiView {
  verdict: AiVerdict;
  /** The AI's own idea of a reachable price. */
  targetPrice: number;
  confidence: number;
  suits: PickKind;
  reason: string;
  risk: string;
}

export type Choice = 'PICK' | 'RESERVE' | 'REJECTED';

export interface Pick extends Prediction {
  company: string;
  industry: string;
  place: number;
  targetPrice: number;
  stopPrice: number;
  likelyPrice: number;
  quantity: number;
  /** Rupees after charges and slippage. */
  profitAtTarget: number;
  profitAtLikely: number;
  lossAtStop: number;
  choice: Choice;
  /** Why it is not chosen. */
  choiceReason?: string;
  reason: string;
  news: NewsItem[];
  fundamentals?: Fundamentals;
  ai?: AiView;
}

export interface MarketView {
  regime: 'STRONG' | 'WEAK';
  /** Nifty ETF against its 100-day average, percent. */
  aboveAveragePct: number;
  move5Pct: number;
  /** Share of the pool above its own 50-day average, percent. */
  breadthPct: number;
}

export interface PicksRun {
  /** Last session whose prices were used. */
  signalDate: string;
  /** Session the list is for. */
  tradeDate: string;
  market: MarketView;
  budget: number;
  poolSize: number;
  models: ModelNote[];
  notes: string[];
  picks: Pick[];
}

export interface ModelNote {
  kind: PickKind;
  rows: number;
  record: TargetRecord;
}

export interface PickResult {
  tradeDate: string;
  symbol: string;
  exitDate: string;
  outcome: Outcome;
  entryPrice: number;
  movePct: number;
  netPct: number;
  /** Furthest move the right way while the pick was open, stop ignored. */
  bestPct: number;
}
