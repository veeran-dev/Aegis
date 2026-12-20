import type { Clock } from '../clock/clock';
import { executionConfig, type ExecutionConfig } from '../config/execution';
import { RateLimiter } from '../market-data/rateLimiter';
import {
  isTerminal,
  type Broker,
  type BrokerOrder,
  type BrokerPosition,
  type OrderRequest,
} from './broker';

export interface OrderGatewayDeps {
  clock: Clock;
  broker: Broker;
  config?: ExecutionConfig;
  /** Waits between retries; defaults to a Clock timer. */
  sleep?: (ms: number) => Promise<void>;
}

/** Orders that count as "already placed" for idempotency: not failed or cancelled. */
const placedOrder = (order: BrokerOrder): boolean =>
  order.status !== 'REJECTED' && order.status !== 'CANCELLED';

/**
 * The only way Execution talks to the broker. Every call goes through one rate
 * limiter, is awaited by the caller (never fire-and-forget), and order
 * placement is idempotent: an order with the same tag that is already in the
 * order book is returned instead of being placed again.
 */
export class OrderGateway {
  private readonly config: ExecutionConfig;
  private readonly limiter: RateLimiter;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly deps: OrderGatewayDeps) {
    this.config = deps.config ?? executionConfig;
    this.sleep =
      deps.sleep ??
      ((ms) =>
        new Promise<void>((resolve) => {
          deps.clock.after(ms, resolve);
        }));
    this.limiter = new RateLimiter(
      deps.clock,
      this.config.brokerMaxRequestsPerSecond,
      this.sleep,
    );
  }

  /** Places the order unless one with the same tag is already live or filled. */
  async ensureOrder(request: OrderRequest): Promise<BrokerOrder> {
    const existing = (await this.orders()).find(
      (order) => order.tag === request.tag && placedOrder(order),
    );
    if (existing) return existing;

    await this.limiter.acquire();
    const { brokerOrderId } = await this.deps.broker.placeOrder(request);
    const placed = (await this.orders()).find(
      (order) => order.brokerOrderId === brokerOrderId,
    );
    if (!placed)
      throw new Error(`order ${brokerOrderId} not in the order book`);
    return placed;
  }

  /** `ensureOrder` with retries, for orders that must exist (protective stops). */
  async ensureOrderWithRetry(request: OrderRequest): Promise<BrokerOrder> {
    const { retries, retryDelayMs } = this.config.stopPlacement;
    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      try {
        const order = await this.ensureOrder(request);
        if (order.status === 'REJECTED' || order.status === 'CANCELLED') {
          throw new Error(
            `order ${order.brokerOrderId} ${order.status}: ${
              order.reason ?? 'no reason'
            }`,
          );
        }
        return order;
      } catch (error) {
        lastError = error;
        if (attempt < retries) await this.sleep(retryDelayMs);
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  async modify(
    brokerOrderId: string,
    changes: Parameters<Broker['modifyOrder']>[1],
  ): Promise<void> {
    await this.limiter.acquire();
    await this.deps.broker.modifyOrder(brokerOrderId, changes);
  }

  async cancel(brokerOrderId: string): Promise<void> {
    await this.limiter.acquire();
    await this.deps.broker.cancelOrder(brokerOrderId);
  }

  async orders(): Promise<BrokerOrder[]> {
    await this.limiter.acquire();
    return this.deps.broker.getOrders();
  }

  async positions(): Promise<BrokerPosition[]> {
    await this.limiter.acquire();
    return this.deps.broker.getPositions();
  }

  async availableMargin(): Promise<number> {
    await this.limiter.acquire();
    return (await this.deps.broker.getMargins()).available;
  }

  onOrderUpdate(handler: Parameters<Broker['onOrderUpdate']>[0]): void {
    this.deps.broker.onOrderUpdate(handler);
  }
}

export { isTerminal };
