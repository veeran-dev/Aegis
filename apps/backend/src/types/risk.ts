import type { Side } from './core';
import type { Position } from './order';
import type { Signal } from './signal';

/** An approved signal whose entry order has not filled yet; it still holds a slot. */
export interface PendingEntry {
  signalId: string;
  symbol: string;
  side: Side;
  quantity: number;
  entry: number;
  stopLoss: number;
  expiresAt: Date;
}

export interface AccountState {
  /** Starting capital for the day. */
  capital: number;
  availableMargin: number;
  realizedPnl: number;
  unrealizedPnl: number;
  openPositions: Position[];
  /** Approved but unfilled entries; they count against position and trade limits. */
  pending: PendingEntry[];
  tradesToday: number;
  lossesInARow: number;
  killSwitch: boolean;
  lastStopOutAt: Record<string, Date>;
}

export interface RiskCheckResult {
  id: string;
  passed: boolean;
  detail: string;
}

export interface RiskDecision {
  signalId: string;
  approved: boolean;
  /** 0 when rejected. */
  quantity: number;
  checks: RiskCheckResult[];
  decidedAt: Date;
}

export interface RiskVerdict {
  signal: Signal;
  decision: RiskDecision;
}

export interface KillSwitchTripped {
  reason: string;
  at: Date;
}

export interface PnlUpdate {
  realized: number;
  unrealized: number;
}
