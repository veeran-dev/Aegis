import type {
  Broker,
  BrokerOrder,
  BrokerOrderUpdate,
  BrokerPosition,
  OrderRequest,
} from '../../src/execution/broker';

type Method = 'placeOrder' | 'modifyOrder' | 'cancelOrder';

interface Failure {
  method: Method;
  /** Fails only when this returns true for the call's first argument. */
  when: (argument: OrderRequest | string) => boolean;
  remaining: number;
  message: string;
}

/**
 * Wraps a broker and injects the failures real brokers produce: rejected or
 * failing calls, and order updates that never arrive.
 */
export class FaultyBroker implements Broker {
  private readonly failures: Failure[] = [];
  private readonly handlers: Array<(update: BrokerOrderUpdate) => void> = [];
  dropUpdates = false;
  readonly calls: Array<{ method: string; argument: unknown }> = [];

  constructor(private readonly inner: Broker) {
    inner.onOrderUpdate((update) => {
      if (this.dropUpdates) return;
      for (const handler of this.handlers) handler(update);
    });
  }

  /** Makes the next `times` matching calls fail with `message`. */
  failNext(
    method: Method,
    options: {
      times?: number;
      message?: string;
      when?: (argument: OrderRequest | string) => boolean;
    } = {},
  ): void {
    this.failures.push({
      method,
      when: options.when ?? (() => true),
      remaining: options.times ?? 1,
      message: options.message ?? `${method} failed`,
    });
  }

  placeOrder(request: OrderRequest) {
    this.maybeFail('placeOrder', request);
    return this.inner.placeOrder(request);
  }
  modifyOrder(id: string, changes: Parameters<Broker['modifyOrder']>[1]) {
    this.maybeFail('modifyOrder', id);
    return this.inner.modifyOrder(id, changes);
  }
  cancelOrder(id: string) {
    this.maybeFail('cancelOrder', id);
    return this.inner.cancelOrder(id);
  }
  getOrders(): Promise<BrokerOrder[]> {
    return this.inner.getOrders();
  }
  getPositions(): Promise<BrokerPosition[]> {
    return this.inner.getPositions();
  }
  getMargins() {
    return this.inner.getMargins();
  }
  onOrderUpdate(handler: (update: BrokerOrderUpdate) => void): void {
    this.handlers.push(handler);
  }

  private maybeFail(method: Method, argument: OrderRequest | string): void {
    this.calls.push({ method, argument });
    const failure = this.failures.find(
      (f) => f.method === method && f.remaining > 0 && f.when(argument),
    );
    if (failure) {
      failure.remaining -= 1;
      throw new Error(failure.message);
    }
  }
}
