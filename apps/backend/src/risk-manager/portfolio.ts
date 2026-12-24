import type { AccountState } from '../types/risk';
import type { Side } from '../types/core';

/** The part of the account that says what is already committed. */
export type Holdings = Pick<
  AccountState,
  'capital' | 'realizedPnl' | 'unrealizedPnl' | 'openPositions' | 'pending'
>;

interface Exposure {
  side: Side;
  quantity: number;
  entry: number;
  stopLoss: number;
}

const usable = (value: number): boolean => Number.isFinite(value) && value > 0;

/**
 * Loss if the stop is hit, before charges. A stop beyond the entry (breakeven,
 * trailing) risks nothing; a missing stop risks the whole position.
 */
export function riskToStop(e: Exposure): number {
  if (!usable(e.stopLoss)) return e.quantity * e.entry;
  const perShare =
    e.side === 'BUY' ? e.entry - e.stopLoss : e.stopLoss - e.entry;
  return e.quantity * Math.max(0, perShare);
}

/** Open positions plus approved entries that have not filled yet. */
function exposures(account: Holdings): Exposure[] {
  return [
    ...account.openPositions.map((p) => ({
      side: p.side,
      quantity: p.quantity,
      entry: p.entryPrice,
      stopLoss: p.stopLoss,
    })),
    ...account.pending,
  ];
}

/**
 * Own money still free for a new trade: the capital less today's loss and the
 * full value of everything open or pending. Today's profit is not added, and
 * leverage is not counted.
 */
export function capitalLeft(account: Holdings): number {
  const pnl = Math.min(0, account.realizedPnl + account.unrealizedPnl);
  const used = exposures(account).reduce((s, e) => s + e.quantity * e.entry, 0);
  return account.capital + pnl - used;
}

/**
 * Loss for the day if every open and pending trade is stopped out. Realized
 * profit is not used to allow more risk.
 */
export function lossIfAllStopsHit(account: Holdings): number {
  return exposures(account).reduce(
    (sum, e) => sum + riskToStop(e),
    Math.max(0, -account.realizedPnl),
  );
}
