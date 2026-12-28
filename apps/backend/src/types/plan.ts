import type { Side } from './core';

/** One side of a stock's plan for the day. */
export interface PlannedSide {
  side: Side;
  /** The price that must break. */
  level: number;
  /** Where the level comes from, in words. */
  source: string;
  /** Stop and target if the trade is entered exactly at the level. */
  stop: number;
  target: number;
}

/** A stock's row in the morning table (`planRank`). */
export interface PlanRank {
  /** 1 is the best; rejected stocks come last. */
  place: number;
  verdict: 'PICK' | 'RESERVE' | 'REJECTED';
  /** Yesterday's close, which the quantity and profit are worked out from. */
  price: number;
  /** Distance to the target, in percent of the price. */
  movePct: number;
  quantity: number;
  /** Profit at the target after charges and slippage, in rupees. */
  profit: number;
  /** Average result to expect from the stock's own past breaks, in rupees. */
  expected?: number;
  /** Past breaks behind `expected`. */
  breaks?: number;
  /** Share of the full order size risk.ts allows (at most 1). */
  sizeMultiplier: number;
  /** Why it was rejected. */
  reason?: string;
}

/** A stock's plan for the day: what has to happen before it may trade. */
export interface StockPlan {
  symbol: string;
  sides: PlannedSide[];
  /** Why there is no plan; `sides` is empty then. */
  reason?: string;
  /** Only with `planRank` on. */
  rank?: PlanRank;
}

export interface MorningPlanReady {
  at: Date;
  /** Before the open, then once more when the opening range is known. */
  stage: 'BEFORE_OPEN' | 'OPENING_RANGE';
  plans: StockPlan[];
}
