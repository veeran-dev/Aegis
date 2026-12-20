import type { OrderStatus, OrderType } from '../types/order';
import type { Side } from '../types/core';

interface OrderRequestBase {
  symbol: string;
  side: Side;
  quantity: number;
  price?: number;
  triggerPrice?: number;
  /** Alphanumeric, 1-20 characters; stable across retries for idempotency. */
  tag: string;
}

export type OrderRequest = OrderRequestBase &
  (
    | { orderType: 'MARKET' | 'SL-M'; marketProtection: number }
    | { orderType: 'LIMIT' | 'SL'; marketProtection?: never }
  );

export type OrderChanges = Partial<
  Pick<OrderRequestBase, 'quantity' | 'price' | 'triggerPrice'>
> & { marketProtection?: number };

export interface BrokerOrder {
  brokerOrderId: string;
  tag: string;
  symbol: string;
  side: Side;
  quantity: number;
  orderType: OrderType;
  price?: number;
  triggerPrice?: number;
  marketProtection?: number;
  status: OrderStatus;
  reason?: string;
  filledQty: number;
  avgPrice?: number;
  updatedAt: Date;
}

export type BrokerOrderUpdate = BrokerOrder;

export interface BrokerPosition {
  symbol: string;
  /** Positive long, negative short. */
  netQty: number;
  avgPrice: number;
}

/**
 * The broker, as Execution sees it. Implementations: `PaperBroker` (simulated
 * fills) now and `KiteBroker` (live) only after the paper phase is reviewed.
 */
export interface Broker {
  placeOrder(request: OrderRequest): Promise<{ brokerOrderId: string }>;
  modifyOrder(brokerOrderId: string, changes: OrderChanges): Promise<void>;
  cancelOrder(brokerOrderId: string): Promise<void>;
  getOrders(): Promise<BrokerOrder[]>;
  getPositions(): Promise<BrokerPosition[]>;
  getMargins(): Promise<{ available: number }>;
  onOrderUpdate(handler: (update: BrokerOrderUpdate) => void): void;
}

export const TERMINAL_STATUSES: readonly OrderStatus[] = [
  'COMPLETE',
  'CANCELLED',
  'REJECTED',
];

export const isTerminal = (status: OrderStatus): boolean =>
  TERMINAL_STATUSES.includes(status);
