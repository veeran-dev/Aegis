import { SimClock } from '../clock/simClock';
import { FaultyBroker } from '../../test/mocks/faultyBroker';
import { RecordingLogger } from '../../test/mocks/memoryEventStore';
import type { OrderRequest } from './broker';
import { OrderGateway } from './orderGateway';
import { PaperBroker } from './paperBroker';

const request: OrderRequest = {
  symbol: 'NSE:TCS',
  side: 'BUY',
  quantity: 10,
  orderType: 'LIMIT',
  price: 500,
  tag: 'sig1ENTRY',
};

function setup() {
  const clock = new SimClock(new Date('2026-12-17T04:30:00.000Z'));
  const paper = new PaperBroker({
    clock,
    logger: new RecordingLogger(),
    tickSize: () => 0.05,
    capital: 200_000,
    marginFactor: 0.2,
    config: { slippageTicks: 1, fillFraction: 1 },
  });
  const broker = new FaultyBroker(paper);
  const sleeps: number[] = [];
  const gateway = new OrderGateway({
    clock,
    broker,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  return { paper, broker, gateway, sleeps };
}

describe('OrderGateway', () => {
  it('returns the existing order instead of placing the same tag twice', async () => {
    const { paper, gateway } = setup();

    const first = await gateway.ensureOrder(request);
    const second = await gateway.ensureOrder(request);

    expect(second.brokerOrderId).toBe(first.brokerOrderId);
    expect(await paper.getOrders()).toHaveLength(1);
  });

  it('places the tag again when the earlier order was cancelled', async () => {
    const { paper, gateway } = setup();
    const first = await gateway.ensureOrder(request);
    await gateway.cancel(first.brokerOrderId);

    const second = await gateway.ensureOrder(request);

    expect(second.brokerOrderId).not.toBe(first.brokerOrderId);
    expect(await paper.getOrders()).toHaveLength(2);
  });

  it('retries a failing placement and places exactly one order', async () => {
    const { paper, broker, gateway, sleeps } = setup();
    broker.failNext('placeOrder', { times: 2 });

    const order = await gateway.ensureOrderWithRetry(request);

    expect(order.tag).toBe('sig1ENTRY');
    expect(await paper.getOrders()).toHaveLength(1);
    expect(sleeps.filter((ms) => ms === 500)).toHaveLength(2);
  });

  it('gives up with the last error after the configured retries', async () => {
    const { paper, broker, gateway } = setup();
    broker.failNext('placeOrder', { times: 10, message: 'broker down' });

    await expect(gateway.ensureOrderWithRetry(request)).rejects.toThrow(
      'broker down',
    );
    expect(await paper.getOrders()).toEqual([]);
  });

  it('retries a broker-rejected protective stop instead of treating it as protection', async () => {
    const { paper, gateway } = setup();
    await expect(
      gateway.ensureOrderWithRetry({
        ...request,
        tag: 'sig1STOP',
        orderType: 'SL-M',
        marketProtection: -1,
        price: undefined,
        triggerPrice: 500.03,
      }),
    ).rejects.toThrow('TICK_SIZE');
    expect(
      (await paper.getOrders()).every((order) => order.status === 'REJECTED'),
    ).toBe(true);
  });
});
