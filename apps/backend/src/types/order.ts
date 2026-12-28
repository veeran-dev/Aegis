import type { SetupName } from './signal';
import type { Side } from './core';

export type OrderKind = 'ENTRY' | 'STOP' | 'TARGET' | 'SQUARE_OFF';
export type OrderType = 'LIMIT' | 'MARKET' | 'SL' | 'SL-M';
export type OrderStatus =
  | 'PENDING'
  | 'OPEN'
  | 'PARTIAL'
  | 'COMPLETE'
  | 'CANCELLED'
  | 'REJECTED';

export interface Order {
  id: string;
  signalId: string;
  brokerOrderId?: string;
  symbol: string;
  side: Side;
  kind: OrderKind;
  orderType: OrderType;
  quantity: number;
  price?: number;
  triggerPrice?: number;
  status: OrderStatus;
  reason?: string;
  filledQty: number;
  avgPrice?: number;
  createdAt: Date;
  updatedAt: Date;
}

export type PositionState =
  | 'ENTRY_PENDING'
  | 'OPEN_FULL'
  | 'OPEN_HALF_BE'
  | 'CLOSED'
  | 'CANCELLED';

export type ExitReason =
  | 'STOP'
  | 'T1'
  | 'TARGET'
  | 'SQUARE_OFF'
  | 'KILL_SWITCH'
  | 'VWAP_LOST'
  | 'TIME_STOP'
  | 'NEWS'
  | 'TRAIL'
  /** `volumeExit`: a heavy 5m candle closed against the trade. */
  | 'VOLUME'
  /** The protective stop could not be placed, so the position was closed at market. */
  | 'UNPROTECTED';

export interface Position {
  id: string;
  signalId: string;
  /** Set on positions restored after a restart: decides how they are managed. */
  setup?: SetupName;
  symbol: string;
  side: Side;
  state: PositionState;
  quantity: number;
  entryPrice: number;
  stopLoss: number;
  t1: number;
  t2: number;
  exitPrice?: number;
  exitReason?: ExitReason;
  realizedPnl: number;
  openedAt: Date;
  closedAt?: Date;
}
