import { SimClock } from '../clock/simClock';
import { tick } from '../../test/factories/tick';
import { RecordingLogger } from '../../test/mocks/memoryEventStore';
import type { BrokerOrderUpdate, OrderRequest } from './broker';
import type { OrderType } from '../types/order';
import { PaperBroker } from './paperBroker';

function setup(
  options: {
    fillFraction?: number;
    slippageTicks?: number;
    tickSize?: number;
  } = {},
) {
  const clock = new SimClock(new Date('2026-12-17T04:30:00.000Z'));
  const broker = new PaperBroker({
    clock,
    logger: new RecordingLogger(),
    tickSize: () => options.tickSize ?? 0.05,
    capital: 200_000,
    marginFactor: 0.2,
    config: {
      slippageTicks: options.slippageTicks ?? 1,
      fillFraction: options.fillFraction ?? 1,
    },
  });
  const updates: BrokerOrderUpdate[] = [];
  broker.onOrderUpdate((u) => updates.push(u));
  const price = (value: number, at = '10:00:00') =>
    broker.onTick(tick(at, { price: value }));
  const place = (
    request: Partial<Omit<OrderRequest, 'orderType' | 'marketProtection'>> & {
      orderType: OrderType;
      marketProtection?: number;
    },
  ) => {
    const { orderType, marketProtection, ...rest } = request;
    const base = {
      symbol: 'NSE:TCS',
      side: 'BUY' as const,
      quantity: 10,
      tag: 'sigENTRY',
      ...rest,
    };
    return broker.placeOrder(
      orderType === 'MARKET' || orderType === 'SL-M'
        ? { ...base, orderType, marketProtection: marketProtection ?? -1 }
        : { ...base, orderType },
    );
  };
  const order = async (id: string) =>
    (await broker.getOrders()).find((o) => o.brokerOrderId === id);
  return { broker, updates, price, place, order };
}

describe('PaperBroker order matching', () => {
  it('requires protection in the market-order type contract', () => {
    // @ts-expect-error SL-M requests require market protection.
    const invalid: OrderRequest = {
      symbol: 'NSE:TCS',
      side: 'SELL',
      quantity: 1,
      orderType: 'SL-M',
      triggerPrice: 98,
      tag: 'stop',
    };
    expect(invalid.orderType).toBe('SL-M');
  });

  it.each(['MARKET', 'SL-M'] as const)(
    'rejects %s with missing or invalid protection',
    async (orderType) => {
      const { broker, order, updates } = setup();
      const base: OrderRequest = {
        symbol: 'NSE:TCS',
        side: 'SELL',
        quantity: 1,
        orderType,
        triggerPrice: 98,
        marketProtection: -1,
        tag: 'stop',
      };
      for (const protection of [undefined, 0, -2, NaN, Infinity, 101]) {
        const request = { ...base };
        if (protection === undefined)
          Reflect.deleteProperty(request, 'marketProtection');
        else request.marketProtection = protection;
        const placed = await broker.placeOrder(request);
        expect(await order(placed.brokerOrderId)).toMatchObject({
          status: 'REJECTED',
          reason: 'MARKET_PROTECTION',
          filledQty: 0,
        });
      }
      expect(
        updates.every((update) => update.reason === 'MARKET_PROTECTION'),
      ).toBe(true);
    },
  );

  it.each([
    ['SELL', 98, 97.02, 97],
    ['BUY', 102, 103.02, 103.05],
  ] as const)(
    'SL-M %s fills at the band boundary and stays open beyond it',
    async (side, triggerPrice, boundary, beyond) => {
      const { place, price, order, updates } = setup({
        slippageTicks: 0,
        tickSize: 0.01,
      });
      price(100);
      const first = await place({
        orderType: 'SL-M',
        side,
        triggerPrice,
        marketProtection: 1,
      });
      price(boundary);
      expect(await order(first.brokerOrderId)).toMatchObject({
        status: 'COMPLETE',
      });
      expect((await order(first.brokerOrderId))?.avgPrice).toBeCloseTo(
        boundary,
      );

      price(100);
      const second = await place({
        orderType: 'SL-M',
        side,
        triggerPrice,
        marketProtection: 1,
      });
      price(beyond);
      expect(await order(second.brokerOrderId)).toMatchObject({
        status: 'OPEN',
        filledQty: 0,
        reason: 'MARKET_PROTECTION',
      });
      expect(updates.at(-1)).toMatchObject({
        brokerOrderId: second.brokerOrderId,
        status: 'OPEN',
        reason: 'MARKET_PROTECTION',
      });
      price(100);
      expect(await order(second.brokerOrderId)).toMatchObject({
        status: 'COMPLETE',
        avgPrice: 100,
      });
    },
  );

  it('retains the MARKET placement reference across partial fills and emits a blocked update', async () => {
    const { place, price, order, updates } = setup({
      fillFraction: 0.5,
      slippageTicks: 0,
    });
    price(100);
    const placed = await place({ orderType: 'MARKET', marketProtection: 1 });
    price(101.05);
    expect(await order(placed.brokerOrderId)).toMatchObject({
      status: 'PARTIAL',
      filledQty: 5,
      reason: 'MARKET_PROTECTION',
    });
    expect(updates.at(-1)).toMatchObject({ reason: 'MARKET_PROTECTION' });
    price(101);
    expect(await order(placed.brokerOrderId)).toMatchObject({
      status: 'PARTIAL',
      filledQty: 7,
    });
    expect((await order(placed.brokerOrderId))?.reason).toBeUndefined();
  });

  it.each([
    [99, 2],
    [100, 1],
    [500, 1],
    [500.05, 0.5],
  ])(
    'uses the equity AUTO band at reference %s',
    async (reference, percent) => {
      const { place, price, order } = setup({
        slippageTicks: 0,
        tickSize: 0.01,
        fillFraction: 0.5,
      });
      price(reference);
      const placed = await place({ orderType: 'MARKET' });
      price(reference * (1 + percent / 100));
      expect(await order(placed.brokerOrderId)).toMatchObject({
        status: 'PARTIAL',
        filledQty: 7,
      });
      price(reference * (1 + percent / 100) + 0.01);
      expect(await order(placed.brokerOrderId)).toMatchObject({
        status: 'PARTIAL',
        filledQty: 7,
        reason: 'MARKET_PROTECTION',
      });
    },
  );

  it('MARKET fills at the last price plus slippage against the order', async () => {
    const { price, place, order } = setup();
    price(100);

    const { brokerOrderId } = await place({ orderType: 'MARKET' });

    expect(await order(brokerOrderId)).toMatchObject({
      status: 'COMPLETE',
      filledQty: 10,
      avgPrice: 100.05,
    });
    const sell = await place({
      orderType: 'MARKET',
      side: 'SELL',
      tag: 'sigEXIT',
    });
    expect((await order(sell.brokerOrderId))?.avgPrice).toBe(99.95);
  });

  it('MARKET waits for the first tick when no price is known yet', async () => {
    const { price, place, order } = setup();

    const { brokerOrderId } = await place({ orderType: 'MARKET' });
    expect((await order(brokerOrderId))?.status).toBe('OPEN');

    price(100);
    expect((await order(brokerOrderId))?.status).toBe('COMPLETE');
  });

  it.each([
    [
      'BUY fills at the limit once the price reaches it',
      'BUY' as const,
      99.9,
      100.1,
      99.9,
    ],
    [
      'SELL fills at the limit once the price reaches it',
      'SELL' as const,
      100.1,
      99.9,
      100.1,
    ],
  ])('LIMIT: %s', async (_name, side, limit, away, expected) => {
    const { price, place, order } = setup();
    price(100);
    const { brokerOrderId } = await place({
      orderType: 'LIMIT',
      side,
      price: limit,
    });
    expect((await order(brokerOrderId))?.status).toBe('OPEN');

    price(away === 100.1 ? 100.0 : 100.05); // not there yet
    expect((await order(brokerOrderId))?.status).toBe('OPEN');
    price(limit);

    expect(await order(brokerOrderId)).toMatchObject({
      status: 'COMPLETE',
      avgPrice: expected,
    });
  });

  it('SL-M sell (protective stop) triggers when the price falls to the trigger and fills with slippage', async () => {
    const { price, place, order } = setup();
    price(100);
    const { brokerOrderId } = await place({
      orderType: 'SL-M',
      side: 'SELL',
      triggerPrice: 98,
    });

    price(98.5);
    expect((await order(brokerOrderId))?.status).toBe('OPEN');
    price(97.5); // gap through the trigger

    expect(await order(brokerOrderId)).toMatchObject({
      status: 'COMPLETE',
      avgPrice: 97.45,
    });
  });

  it('SL-M buy mirrors: triggers on a rise', async () => {
    const { price, place, order } = setup();
    price(100);
    const { brokerOrderId } = await place({
      orderType: 'SL-M',
      side: 'BUY',
      triggerPrice: 102,
    });

    price(102.5);

    expect(await order(brokerOrderId)).toMatchObject({
      status: 'COMPLETE',
      avgPrice: 102.55,
    });
  });

  it('SL (stop-limit) buy triggers on the cross, then only fills within its limit', async () => {
    const { price, place, order } = setup();
    price(100);
    const { brokerOrderId } = await place({
      orderType: 'SL',
      side: 'BUY',
      triggerPrice: 101,
      price: 101.2,
    });

    price(101.5); // crossed the trigger but gapped above the limit
    expect((await order(brokerOrderId))?.status).toBe('OPEN');
    price(101.1); // back within the limit: fills

    expect(await order(brokerOrderId)).toMatchObject({
      status: 'COMPLETE',
      avgPrice: 101.1,
    });
  });

  it('fills partially when configured, completing on later ticks', async () => {
    const { price, place, order, updates } = setup({ fillFraction: 0.5 });
    price(100);

    const { brokerOrderId } = await place({
      orderType: 'MARKET',
      quantity: 10,
    });
    expect(await order(brokerOrderId)).toMatchObject({
      status: 'PARTIAL',
      filledQty: 5,
    });
    price(100.2);
    expect(await order(brokerOrderId)).toMatchObject({
      status: 'PARTIAL',
      filledQty: 7,
    });
    price(100.3);
    price(100.4);
    price(100.5);

    expect(await order(brokerOrderId)).toMatchObject({
      status: 'COMPLETE',
      filledQty: 10,
    });
    expect(updates.map((u) => u.status)[0]).toBe('OPEN');
  });

  it('streams every state change to listeners in order', async () => {
    const { price, place, broker, updates } = setup();
    price(100);
    const { brokerOrderId } = await place({ orderType: 'LIMIT', price: 99 });

    await broker.cancelOrder(brokerOrderId);

    expect(updates.map((u) => u.status)).toEqual(['OPEN', 'CANCELLED']);
    expect(updates[0].tag).toBe('sigENTRY');
  });
});

describe('PaperBroker rules', () => {
  it.each(['a'.repeat(21), 'signal:ENTRY', ''])(
    'rejects invalid tag %s without filling',
    async (tag) => {
      const { place, order, price, updates } = setup();
      price(100);
      const placed = await place({ orderType: 'MARKET', tag });
      expect(await order(placed.brokerOrderId)).toMatchObject({
        status: 'REJECTED',
        reason: 'TAG_INVALID',
        filledQty: 0,
      });
      expect(updates[0]).toMatchObject({
        status: 'REJECTED',
        reason: 'TAG_INVALID',
      });
    },
  );

  it('accepts a 20-character alphanumeric tag', async () => {
    const { place, order } = setup();
    const placed = await place({ orderType: 'MARKET', tag: 'A'.repeat(20) });
    expect(await order(placed.brokerOrderId)).toMatchObject({ status: 'OPEN' });
  });

  it('rejects off-grid prices and triggers without matching the order', async () => {
    const { place, order, price, updates } = setup({ tickSize: 0.1 });
    price(3412.6);
    const rejected = await place({ orderType: 'LIMIT', price: 3412.65 });
    expect(await order(rejected.brokerOrderId)).toMatchObject({
      status: 'REJECTED',
      reason: 'TICK_SIZE',
      filledQty: 0,
    });
    expect(updates[0]).toMatchObject({
      status: 'REJECTED',
      reason: 'TICK_SIZE',
    });
    const trigger = await place({ orderType: 'SL-M', triggerPrice: 3412.65 });
    expect(await order(trigger.brokerOrderId)).toMatchObject({
      status: 'REJECTED',
    });
    const accepted = await place({ orderType: 'LIMIT', price: 3412.6 });
    expect(await order(accepted.brokerOrderId)).toMatchObject({
      status: 'COMPLETE',
    });
  });

  it('rejects off-grid modifications without changing the existing stop', async () => {
    const { place, broker, order } = setup({ tickSize: 0.1 });
    const placed = await place({ orderType: 'SL-M', triggerPrice: 3412.6 });
    await expect(
      broker.modifyOrder(placed.brokerOrderId, { triggerPrice: 3412.65 }),
    ).rejects.toThrow('TICK_SIZE');
    expect(await order(placed.brokerOrderId)).toMatchObject({
      status: 'OPEN',
      triggerPrice: 3412.6,
    });
  });

  it.each([
    ['zero quantity', { orderType: 'MARKET' as const, quantity: 0 }],
    ['fractional quantity', { orderType: 'MARKET' as const, quantity: 1.5 }],
    ['LIMIT without a price', { orderType: 'LIMIT' as const }],
    ['SL-M without a trigger', { orderType: 'SL-M' as const }],
    [
      'SL without a limit price',
      { orderType: 'SL' as const, triggerPrice: 100 },
    ],
  ])('rejects %s', async (_name, request) => {
    const { place } = setup();

    await expect(place(request)).rejects.toThrow(/rejected/);
  });

  it('cannot cancel or modify an order that is already complete', async () => {
    const { price, place, broker } = setup();
    price(100);
    const { brokerOrderId } = await place({ orderType: 'MARKET' });

    await expect(broker.cancelOrder(brokerOrderId)).rejects.toThrow(/COMPLETE/);
    await expect(
      broker.modifyOrder(brokerOrderId, { quantity: 5 }),
    ).rejects.toThrow(/COMPLETE/);
  });

  it('modifies an open stop (e.g. moving it to breakeven) and re-evaluates it', async () => {
    const { price, place, broker, order } = setup();
    price(100);
    const { brokerOrderId } = await place({
      orderType: 'SL-M',
      side: 'SELL',
      triggerPrice: 95,
    });

    await broker.modifyOrder(brokerOrderId, { triggerPrice: 99.5 });
    price(99.4);

    expect(await order(brokerOrderId)).toMatchObject({
      status: 'COMPLETE',
      triggerPrice: 99.5,
    });
  });

  it('rejects unknown orders', async () => {
    const { broker } = setup();

    await expect(broker.cancelOrder('NOPE')).rejects.toThrow(/unknown order/);
  });
});

describe('PaperBroker positions and margin', () => {
  it('tracks net quantity and average price, and flattens on the closing fill', async () => {
    const { price, place, broker } = setup({ slippageTicks: 0 });
    price(100);
    await place({ orderType: 'MARKET', quantity: 10 });
    price(102);
    await place({ orderType: 'MARKET', quantity: 10, tag: 'sigENTRY2' });

    expect(await broker.getPositions()).toEqual([
      { symbol: 'NSE:TCS', netQty: 20, avgPrice: 101 },
    ]);

    price(103);
    await place({
      orderType: 'MARKET',
      side: 'SELL',
      quantity: 20,
      tag: 'sigEXIT',
    });
    expect(await broker.getPositions()).toEqual([]);
  });

  it('reports the margin left after open positions', async () => {
    const { price, place, broker } = setup({ slippageTicks: 0 });
    price(1_000);

    await place({ orderType: 'MARKET', quantity: 50 });

    // 50 x 1,000 x 0.2 = 10,000 used
    expect(await broker.getMargins()).toEqual({ available: 190_000 });
  });
});
