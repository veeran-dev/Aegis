import type { CostRates } from '../config/costs';
import type { Side } from '../types/core';
import { computeCharges } from './charges';

export interface IntradayMove {
  side: Side;
  price: number;
  quantity: number;
  /** Price move in the trade's direction; negative for a loss. */
  distance: number;
  slippagePct: number;
}

/** Rupees left from an intraday move after charges and assumed slippage. */
export function intradayProfit(move: IntradayMove, rates: CostRates): number {
  const { side, price, quantity, distance, slippagePct } = move;
  if (quantity === 0) return 0;
  const value = quantity * price;
  const exit =
    quantity * (side === 'BUY' ? price + distance : price - distance);
  const { total } =
    side === 'BUY'
      ? computeCharges(value, exit, rates)
      : computeCharges(exit, value, rates);
  return quantity * distance - (total + (slippagePct / 100) * value);
}
