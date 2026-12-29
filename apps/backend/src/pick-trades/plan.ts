import { ratesFor, computeCharges } from '../shared/charges';
import { nseTickSizeForPrice } from '../shared/tickSize';
import { deliveryCharges } from '../swing/charges';
import { nextSession } from '../swing/calendar';
import type { Side } from '../types/core';
import type { NormalizedTick } from '../types/tick';
import type { PickTradeKind, PlannedPick } from './types';

export const directionOf = (side: Side): 1 | -1 => (side === 'BUY' ? 1 : -1);

/**
 * Paper fill of a market order: the quote on the other side, or the last price
 * moved against us by the slippage, whichever is worse.
 */
export function marketFill(
  side: Side,
  tick: Pick<NormalizedTick, 'price' | 'bestBid' | 'bestAsk'>,
  slippageTicks: number,
): number {
  const slip = slippageTicks * nseTickSizeForPrice(tick.price);
  const price =
    side === 'BUY'
      ? Math.max(tick.price + slip, tick.bestAsk ?? 0)
      : Math.min(tick.price - slip, tick.bestBid ?? Infinity);
  return Number(price.toFixed(2));
}

/**
 * Stop and target around the real entry. The stop is rounded towards the entry
 * and the target away from it, so rounding never widens the risk or lowers the
 * reward the pick was chosen for.
 */
export function exitPrices(
  pick: Pick<PlannedPick, 'side' | 'stopPct' | 'targetPct'>,
  entry: number,
): { stop: number; target: number } {
  const dir = directionOf(pick.side);
  const at = (pct: number) => {
    const price = entry * (1 + (dir * pct) / 100);
    const tick = nseTickSizeForPrice(price);
    const steps = price / tick;
    const rounded =
      dir === 1 ? Math.ceil(steps - 1e-6) : Math.floor(steps + 1e-6);
    return Number((rounded * tick).toFixed(2));
  };
  return { stop: at(-pick.stopPct), target: at(pick.targetPct) };
}

/** The session a trade ends on when neither the stop nor the target is hit. */
export function lastSession(tradeDate: string, sessions: number): string {
  let day = tradeDate;
  for (let i = 1; i < sessions; i += 1) day = nextSession(day);
  return day;
}

const round2 = (value: number): number => Math.round(value * 100) / 100;

/** Rupees when the whole quantity leaves at `exit`. */
export function resultOf(
  trade: {
    kind: PickTradeKind;
    side: Side;
    quantity: number;
    entryPrice: number;
  },
  exit: number,
  exitDate: string,
): { grossPnl: number; charges: number; netPnl: number } {
  const { kind, side, quantity, entryPrice } = trade;
  const value = quantity * entryPrice;
  const exitValue = quantity * exit;
  const [buy, sell] = side === 'BUY' ? [value, exitValue] : [exitValue, value];
  const charges =
    kind === 'INTRADAY'
      ? computeCharges(buy, sell, ratesFor(exitDate)).total
      : deliveryCharges('BUY', buy) + deliveryCharges('SELL', sell);
  const gross = (exitValue - value) * directionOf(side);
  return {
    grossPnl: round2(gross),
    charges: round2(charges),
    netPnl: round2(gross - charges),
  };
}
