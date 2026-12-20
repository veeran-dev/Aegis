import type { Clock } from '../clock/clock';
import { executionConfig, type ExecutionConfig } from '../config/execution';
import type { AppLogger } from '../logger/appLogger';
import type { NormalizedTick } from '../types/tick';
import {
  isTerminal,
  type Broker,
  type BrokerOrder,
  type BrokerOrderUpdate,
  type BrokerPosition,
  type OrderRequest,
} from './broker';
import { isValidBrokerTag } from './orderTag';

export interface PaperBrokerDeps {
  clock: Clock;
  logger: AppLogger;
  tickSize(symbol: string): number;
  /** Starting capital for the simulated margin. */
  capital: number;
  /** Margin required per rupee of position value. */
  marginFactor: number;
  config?: ExecutionConfig['paper'];
}

interface PaperOrder extends BrokerOrder {
  /** SL orders become limit orders once the trigger price is crossed. */
  triggered: boolean;
}

const toBrokerOrder = (paperOrder: PaperOrder): BrokerOrder => {
  const { triggered, ...order } = paperOrder;
  return triggered ? order : { ...order };
};

/**
 * Simulated broker for paper trading. Orders fill from ticks:
 *
 * - MARKET fills at the last price moved against the order by the slippage.
 * - LIMIT fills at its limit once the price reaches it (no price improvement).
 * - SL-M triggers when the price crosses the trigger and fills with slippage.
 * - SL triggers on the cross, then behaves like a limit order.
 *
 * It enforces the same order rules a real broker does (valid quantity, prices
 * and triggers; no changes after a terminal state), so the execution code is
 * exercised against realistic failures.
 */
export class PaperBroker implements Broker {
  private readonly config: ExecutionConfig['paper'];
  private readonly orders = new Map<string, PaperOrder>();
  private readonly positions = new Map<string, BrokerPosition>();
  private readonly lastPrice = new Map<string, number>();
  private readonly handlers: Array<(update: BrokerOrderUpdate) => void> = [];
  private sequence = 0;

  constructor(private readonly deps: PaperBrokerDeps) {
    this.config = deps.config ?? executionConfig.paper;
  }

  async placeOrder(request: OrderRequest): Promise<{ brokerOrderId: string }> {
    this.validate(request);
    const invalidTag = !isValidBrokerTag(request.tag);
    const invalidTick = [request.price, request.triggerPrice].some(
      (price) =>
        price !== undefined &&
        !isTickMultiple(price, this.deps.tickSize(request.symbol)),
    );
    const brokerOrderId = `PAPER-${(this.sequence += 1)}`;
    const order: PaperOrder = {
      brokerOrderId,
      tag: request.tag,
      symbol: request.symbol,
      side: request.side,
      quantity: request.quantity,
      orderType: request.orderType,
      ...(request.price !== undefined ? { price: request.price } : {}),
      ...(request.triggerPrice !== undefined
        ? { triggerPrice: request.triggerPrice }
        : {}),
      status: invalidTag || invalidTick ? 'REJECTED' : 'OPEN',
      ...(invalidTag
        ? { reason: 'TAG_INVALID' }
        : invalidTick
        ? { reason: 'TICK_SIZE' }
        : {}),
      filledQty: 0,
      updatedAt: this.deps.clock.now(),
      triggered: false,
    };
    this.orders.set(brokerOrderId, order);
    this.emit(order);
    const price = this.lastPrice.get(order.symbol);
    if (!invalidTag && !invalidTick && price !== undefined)
      this.match(order, price);
    return { brokerOrderId };
  }

  async modifyOrder(
    brokerOrderId: string,
    changes: Partial<Pick<OrderRequest, 'quantity' | 'price' | 'triggerPrice'>>,
  ): Promise<void> {
    const order = this.open(brokerOrderId);
    const next = { ...order, ...definedOnly(changes) };
    this.validate(next);
    if (
      [next.price, next.triggerPrice].some(
        (price) =>
          price !== undefined &&
          !isTickMultiple(price, this.deps.tickSize(order.symbol)),
      )
    ) {
      throw new Error('rejected: TICK_SIZE');
    }
    if (next.quantity < order.filledQty) {
      throw new Error('quantity cannot be below the filled quantity');
    }
    Object.assign(order, next, { updatedAt: this.deps.clock.now() });
    this.emit(order);
    const price = this.lastPrice.get(order.symbol);
    if (price !== undefined) this.match(order, price);
  }

  async cancelOrder(brokerOrderId: string): Promise<void> {
    const order = this.open(brokerOrderId);
    order.status = 'CANCELLED';
    order.updatedAt = this.deps.clock.now();
    this.emit(order);
  }

  async getOrders(): Promise<BrokerOrder[]> {
    return [...this.orders.values()].map(toBrokerOrder);
  }

  async getPositions(): Promise<BrokerPosition[]> {
    return [...this.positions.values()]
      .filter((position) => position.netQty !== 0)
      .map((position) => ({ ...position }));
  }

  async getMargins(): Promise<{ available: number }> {
    let used = 0;
    for (const position of this.positions.values()) {
      used +=
        Math.abs(position.netQty) * position.avgPrice * this.deps.marginFactor;
    }
    return { available: Math.max(0, this.deps.capital - used) };
  }

  onOrderUpdate(handler: (update: BrokerOrderUpdate) => void): void {
    this.handlers.push(handler);
  }

  /** Feeds a market tick: updates the last price and fills orders it reaches. */
  onTick(tick: NormalizedTick): void {
    this.lastPrice.set(tick.symbol, tick.price);
    for (const order of [...this.orders.values()]) {
      if (order.symbol === tick.symbol && !isTerminal(order.status)) {
        this.match(order, tick.price);
      }
    }
  }

  private validate(
    request: Pick<
      OrderRequest,
      'quantity' | 'orderType' | 'price' | 'triggerPrice'
    >,
  ): void {
    const { quantity, orderType, price, triggerPrice } = request;
    if (!Number.isInteger(quantity) || quantity <= 0) {
      throw new Error('rejected: quantity must be a positive integer');
    }
    const needsPrice = orderType === 'LIMIT' || orderType === 'SL';
    const needsTrigger = orderType === 'SL' || orderType === 'SL-M';
    if (needsPrice && !(price !== undefined && price > 0)) {
      throw new Error('rejected: a positive price is required');
    }
    if (needsTrigger && !(triggerPrice !== undefined && triggerPrice > 0)) {
      throw new Error('rejected: a positive trigger price is required');
    }
  }

  private open(brokerOrderId: string): PaperOrder {
    const order = this.orders.get(brokerOrderId);
    if (!order) throw new Error(`unknown order ${brokerOrderId}`);
    if (isTerminal(order.status)) {
      throw new Error(`order ${brokerOrderId} is already ${order.status}`);
    }
    return order;
  }

  private match(order: PaperOrder, price: number): void {
    const fillPrice = this.fillPrice(order, price);
    if (fillPrice === undefined) return;

    const remaining = order.quantity - order.filledQty;
    const quantity = Math.min(
      remaining,
      Math.max(1, Math.floor(remaining * this.config.fillFraction)),
    );
    const totalValue =
      (order.avgPrice ?? 0) * order.filledQty + fillPrice * quantity;
    order.filledQty += quantity;
    order.avgPrice = totalValue / order.filledQty;
    order.status = order.filledQty === order.quantity ? 'COMPLETE' : 'PARTIAL';
    order.updatedAt = this.deps.clock.now();
    this.applyToPosition(order, quantity, fillPrice);
    this.emit(order);
  }

  /** The price an order would fill at on this tick, or undefined if it does not. */
  private fillPrice(order: PaperOrder, price: number): number | undefined {
    const buy = order.side === 'BUY';
    const slip = this.config.slippageTicks * this.deps.tickSize(order.symbol);
    const against = buy ? price + slip : price - slip;
    const trigger = order.triggerPrice;
    const crossed =
      trigger !== undefined && (buy ? price >= trigger : price <= trigger);

    switch (order.orderType) {
      case 'MARKET':
        return against;
      case 'LIMIT':
        return order.price !== undefined &&
          (buy ? price <= order.price : price >= order.price)
          ? order.price
          : undefined;
      case 'SL-M':
        return crossed ? against : undefined;
      case 'SL':
        if (crossed) order.triggered = true;
        return order.triggered &&
          order.price !== undefined &&
          (buy ? price <= order.price : price >= order.price)
          ? price
          : undefined;
    }
  }

  private applyToPosition(
    order: PaperOrder,
    quantity: number,
    price: number,
  ): void {
    const signed = order.side === 'BUY' ? quantity : -quantity;
    const current = this.positions.get(order.symbol) ?? {
      symbol: order.symbol,
      netQty: 0,
      avgPrice: 0,
    };
    const next = current.netQty + signed;
    const increasing =
      Math.sign(signed) === Math.sign(current.netQty) || current.netQty === 0;
    const avgPrice = increasing
      ? (Math.abs(current.netQty) * current.avgPrice + quantity * price) /
        Math.abs(next || 1)
      : current.avgPrice;
    this.positions.set(order.symbol, {
      symbol: order.symbol,
      netQty: next,
      avgPrice: next === 0 ? 0 : avgPrice,
    });
  }

  private emit(order: PaperOrder): void {
    const update = toBrokerOrder(order);
    for (const handler of this.handlers) {
      try {
        handler(update);
      } catch (error) {
        this.deps.logger.error('Paper broker update handler failed', {
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
}

function definedOnly<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, v]) => v !== undefined),
  ) as Partial<T>;
}

function isTickMultiple(price: number, tickSize: number): boolean {
  const paise = Math.round(price * 100);
  const tickPaise = Math.round(tickSize * 100);
  return (
    Number.isFinite(price) &&
    price > 0 &&
    Number.isSafeInteger(paise) &&
    Math.abs(price * 100 - paise) < 1e-7 &&
    Number.isSafeInteger(tickPaise) &&
    tickPaise > 0 &&
    Math.abs(tickSize * 100 - tickPaise) < 1e-7 &&
    paise % tickPaise === 0
  );
}
