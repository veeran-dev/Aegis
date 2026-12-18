import type { Regime, Side, TradingMode } from '../types/core';

export type TimeBucket =
  | '09:30-10:00'
  | '10:00-11:00'
  | '11:00-12:00'
  | '12:00-13:00'
  | '13:00-14:00'
  | '14:00-14:45'
  | 'OTHER';

export type NewsBucket =
  | 'NONE'
  | 'STRONG_NEG'
  | 'NEG'
  | 'NEUTRAL'
  | 'POS'
  | 'STRONG_POS';

/** Whether the trade went with the market (Nifty regime), against it, or in a flat market. */
export type MarketAlignment = 'WITH' | 'AGAINST' | 'SIDEWAYS';

export interface CostBreakdown {
  brokerage: number;
  stt: number;
  exchangeTxn: number;
  sebiFee: number;
  stampDuty: number;
  gst: number;
  total: number;
}

export interface TradeFact {
  positionId: string;
  signalId: string;
  mode: TradingMode;
  tradeDate: string;
  symbol: string;
  side: Side;
  setup: string;
  quantity: number;
  plannedEntry: number;
  actualEntry: number;
  initialStop: number;
  target: number;
  exitPrice: number;
  exitReason: string;
  turnover: number;
  costs: CostBreakdown;
  grossPnl: number;
  netPnl: number;
  riskPerShare: number;
  riskAmount: number;
  rMultiple: number;
  grossR: number;
  entrySlippage: number;
  exitSlippage: number;
  slippageCost: number;
  maeR: number;
  mfeR: number;
  openedAt: string;
  closedAt: string;
  holdingMinutes: number;
  timeBucket: TimeBucket;
  weekday: number;
  regime: Regime;
  alignment: MarketAlignment;
  newsScore: number;
  newsBucket: NewsBucket;
}

export interface Summary {
  n: number;
  winRate: number;
  avgWinR: number;
  avgLossR: number;
  expectancyR: number;
  expectancyInr: number;
  profitFactor: number | null;
  netPnl: number;
  grossPnl: number;
  totalCosts: number;
  costDrag: number | null;
  totalSlippage: number;
  longestLosingStreak: number;
  avgHoldingMinutes: number;
  lowSample: boolean;
}

export interface EquityPoint {
  date: string;
  netPnl: number;
  equity: number;
  drawdown: number;
  drawdownPct: number;
}

export type Dimension =
  | 'setup'
  | 'symbol'
  | 'timeBucket'
  | 'weekday'
  | 'regime'
  | 'alignment'
  | 'newsBucket'
  | 'exitReason'
  | 'side';
