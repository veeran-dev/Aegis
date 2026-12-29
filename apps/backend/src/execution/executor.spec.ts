import { InProcessBus } from '../bus/inProcessBus';
import type { AnyEnvelope, TypedEnvelope } from '../bus/envelope';
import type { BusEventType } from '../bus/events';
import { SimClock } from '../clock/simClock';
import { levels, snapshot5m } from '../../test/factories/signals';
import { executionConfig, type MarketProtection } from '../config/execution';
import { rules, type RulesConfig } from '../config/rules';
import type { Position } from '../types/order';
import type { RiskDecision } from '../types/risk';
import type { Signal } from '../types/signal';
import { istTime, riskSignal } from '../../test/factories/risk';
import { tick } from '../../test/factories/tick';
import { FaultyBroker } from '../../test/mocks/faultyBroker';
import { RecordingLogger } from '../../test/mocks/memoryEventStore';
import {
  Executor,
  type OpenPositionReader,
  type SignalTagStore,
} from './executor';
import { OrderGateway } from './orderGateway';
import { PaperBroker } from './paperBroker';
import { attachPaperFeed } from './paperFeed';
import { buildTag, parseTag, shortId } from './orderTag';
import * as orderTags from './orderTag';

const SYMBOL = 'NSE:TCS';

/** Example 1: BUY, buy-stop at 500.65, stop 497.70, T1 503.60, T2 505.50. */
const longSignal = (overrides: Partial<Signal> = {}): Signal =>
  riskSignal({
    id: 'sig-1',
    symbol: SYMBOL,
    entry: 500.65,
    stopLoss: 497.7,
    riskPerShare: 2.95,
    t1: 503.6,
    t2: 505.5,
    entryType: 'STOP',
    createdAt: istTime('10:30:00'),
    validUntil: istTime('10:35:00'),
    ...overrides,
  });

function setup(
  options: {
    fillFraction?: number;
    recovery?: OpenPositionReader;
    tagStore?: SignalTagStore;
    marketProtection?: MarketProtection;
    rulesConfig?: RulesConfig;
  } = {},
) {
  const clock = new SimClock(istTime('10:30:00'));
  const logger = new RecordingLogger();
  const hub = new InProcessBus(clock, 'paper', logger);
  const paper = new PaperBroker({
    clock,
    logger,
    tickSize: () => 0.05,
    capital: 200_000,
    marginFactor: 0.2,
    config: { slippageTicks: 1, fillFraction: options.fillFraction ?? 1 },
  });
  const broker = new FaultyBroker(paper);
  const gateway = new OrderGateway({
    clock,
    broker,
    sleep: async () => undefined,
  });
  const bus = hub.forModule('execution');
  attachPaperFeed(bus, paper);
  let counter = 0;
  const executor = new Executor({
    clock,
    bus,
    gateway,
    tickSizes: { tickSize: () => 0.05 },
    logger,
    newId: () => `id-${(counter += 1)}`,
    recovery: options.recovery,
    tagStore: options.tagStore,
    config: options.marketProtection
      ? { ...executionConfig, marketProtection: options.marketProtection }
      : executionConfig,
    ...(options.rulesConfig ? { rulesConfig: options.rulesConfig } : {}),
  });
  executor.start();

  const events: AnyEnvelope[] = [];
  hub.onAny((e) => {
    events.push(e);
  });
  const ofType = <K extends BusEventType>(type: K): TypedEnvelope<K>[] =>
    events.filter((e) => e.type === type) as TypedEnvelope<K>[];
  const market = hub.forModule('market-data');
  const risk = hub.forModule('risk-manager');

  /** One tick, one second after the previous one (keeps P&L throttling realistic). */
  const price = async (value: number) => {
    clock.advanceBy(1_000);
    market.emit('tick', tick('10:30:00', { symbol: SYMBOL, price: value }));
    await executor.settle();
  };
  const approve = async (
    signal: Signal,
    quantity = 50,
    overrides: Partial<RiskDecision> = {},
    correlationId: string | null = signal.id,
  ) => {
    risk.emit(
      'risk.approved',
      {
        signal,
        decision: {
          signalId: signal.id,
          approved: true,
          quantity,
          checks: [],
          decidedAt: clock.now(),
          ...overrides,
        },
      },
      correlationId === null ? undefined : { correlationId },
    );
    await executor.settle();
  };
  const bookOf = async () => paper.getOrders();
  const live = async (kind: 'E' | 'S') =>
    (await paper.getOrders()).find(
      (o) =>
        parseTag(o.tag)?.kind === kind &&
        o.status !== 'CANCELLED' &&
        o.status !== 'REJECTED',
    );
  const alerts = () => ofType('system.alert').map((e) => e.payload);
  return {
    clock,
    hub,
    paper,
    broker,
    executor,
    ofType,
    price,
    approve,
    bookOf,
    live,
    alerts,
    market,
    risk,
    events,
  };
}

type Harness = ReturnType<typeof setup>;

/** Opens the Example 1 position: approved, entry triggered and filled at 500.70. */
async function openPosition(h: Harness, signal = longSignal(), quantity = 50) {
  await h.approve(signal, quantity);
  await h.price(500);
  await h.price(500.7);
}

describe('Executor: the full trade (paper)', () => {
  it('carries configured protection on stops, breakeven modifications and target exits', async () => {
    const h = setup({ marketProtection: { mode: 'PERCENT', value: 2 } });
    const modify = jest.spyOn(h.paper, 'modifyOrder');
    await openPosition(h);
    expect(await h.live('S')).toMatchObject({ marketProtection: 2 });
    await h.price(503.6);
    expect(modify).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ triggerPrice: 501.5, marketProtection: 2 }),
    );
    expect(
      (await h.bookOf()).find((order) => parseTag(order.tag)?.kind === 'T'),
    ).toMatchObject({
      orderType: 'MARKET',
      marketProtection: 2,
    });
  });

  it.each(['square-off', 'kill switch'] as const)(
    'uses automatic protection for %s exits',
    async (operation) => {
      const h = setup();
      await openPosition(h);
      if (operation === 'square-off') await h.executor.squareOffAll();
      else {
        h.risk.emit('killswitch.tripped', {
          reason: 'test',
          at: h.clock.now(),
        });
        await h.executor.settle();
      }
      expect(
        (await h.bookOf()).find((order) => parseTag(order.tag)?.kind === 'X'),
      ).toMatchObject({
        orderType: 'MARKET',
        marketProtection: -1,
      });
    },
  );

  it('escalates a stop blocked by its band and closes only the open position', async () => {
    const h = setup();
    await openPosition(h);
    await h.price(490);
    expect(h.alerts()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'error',
          message: expect.stringContaining(
            'cannot fill within market protection',
          ),
        }),
      ]),
    );
    expect(
      h
        .ofType('order.updated')
        .some(
          (event) =>
            event.payload.kind === 'STOP' &&
            event.payload.reason === 'MARKET_PROTECTION',
        ),
    ).toBe(true);
    expect(h.ofType('position.closed')[0].payload.exitReason).toBe(
      'UNPROTECTED',
    );
    expect(await h.paper.getPositions()).toEqual([]);
    expect(
      (await h.bookOf()).find((order) => parseTag(order.tag)?.kind === 'X'),
    ).toMatchObject({
      quantity: 50,
      marketProtection: -1,
      status: 'COMPLETE',
    });
  });

  it('accounts for a stop fill racing its cancellation before placing the emergency exit', async () => {
    const h = setup({ fillFraction: 0.5 });
    await h.approve(longSignal(), 4);
    await h.price(500.7);
    await h.price(500.8);
    h.clock.advanceTo(istTime('10:35:01'));
    await h.executor.settle();
    expect(h.executor.stateOf('sig-1')?.openQty).toBe(3);

    const cancel = h.paper.cancelOrder.bind(h.paper);
    jest.spyOn(h.paper, 'cancelOrder').mockImplementationOnce(async (id) => {
      h.paper.onTick(tick('10:35:02', { symbol: SYMBOL, price: 497.6 }));
      await cancel(id);
    });
    await h.price(490);
    const exit = (await h.bookOf()).find(
      (order) => parseTag(order.tag)?.kind === 'X',
    );
    expect(exit).toMatchObject({ quantity: 2, status: 'PARTIAL' });
    await h.price(497.6);
    expect(await h.paper.getPositions()).toEqual([]);
  });

  it('alerts critically and keeps the position open when the market exit is blocked', async () => {
    const h = setup({ marketProtection: { mode: 'PERCENT', value: 0.001 } });
    await openPosition(h);
    await h.executor.squareOffAll();
    expect(h.alerts()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'critical',
          message: expect.stringContaining('Market exit'),
        }),
      ]),
    );
    expect(await h.paper.getPositions()).toHaveLength(1);
    expect(
      (await h.bookOf()).find((order) => parseTag(order.tag)?.kind === 'X'),
    ).toMatchObject({ status: 'OPEN', reason: 'MARKET_PROTECTION' });
  });

  it('places a stop-limit entry, protects the fill with a broker stop, scales out at T1, exits at T2', async () => {
    const h = setup();

    await h.approve(longSignal());
    const entry = await h.live('E');
    expect(entry).toMatchObject({
      orderType: 'SL',
      side: 'BUY',
      quantity: 50,
      triggerPrice: 500.65,
      price: 501.15, // trigger + 0.1% protection, on the tick grid
    });

    await h.price(500); // below the trigger: nothing happens
    expect(h.ofType('position.opened')).toHaveLength(0);
    await h.price(500.7); // triggers and fills

    const [opened] = h.ofType('position.opened');
    expect(opened.payload).toMatchObject({
      symbol: SYMBOL,
      quantity: 50,
      entryPrice: 500.7,
      stopLoss: 497.7,
    });
    expect(opened.correlationId).toBe('sig-1');
    expect(await h.live('S')).toMatchObject({
      orderType: 'SL-M',
      side: 'SELL',
      quantity: 50,
      triggerPrice: 497.7,
    });

    await h.price(503.6); // T1: sell half, stop on the rest to breakeven + costs
    expect(h.executor.stateOf('sig-1')).toMatchObject({
      state: 'OPEN_HALF_BE',
      openQty: 25,
      stop: 501.5,
    });
    expect(await h.live('S')).toMatchObject({
      quantity: 25,
      triggerPrice: 501.5,
    });
    expect((await h.paper.getPositions())[0].netQty).toBe(25);

    await h.price(505.5); // T2: everything else
    const [closed] = h.ofType('position.closed');
    expect(closed.payload).toMatchObject({
      state: 'CLOSED',
      exitReason: 'TARGET',
    });
    // 25 x (503.55 - 500.70) + 25 x (505.45 - 500.70)
    expect(closed.payload.realizedPnl).toBeCloseTo(190, 8);
    expect(await h.paper.getPositions()).toEqual([]);
    expect(
      (await h.bookOf()).filter(
        (o) => o.status === 'OPEN' || o.status === 'PARTIAL',
      ),
    ).toEqual([]);
  });

  it('streams order.updated for every order with the signal as correlation id', async () => {
    const h = setup();
    await openPosition(h);

    const kinds = new Set(h.ofType('order.updated').map((e) => e.payload.kind));

    expect(kinds).toEqual(new Set(['ENTRY', 'STOP']));
    expect(
      h.ofType('order.updated').every((e) => e.correlationId === 'sig-1'),
    ).toBe(true);
    const complete = h
      .ofType('order.updated')
      .filter((e) => e.payload.status === 'COMPLETE');
    expect(complete.map((e) => e.payload.kind)).toEqual(['ENTRY']);
  });

  it('is closed out by the broker stop, which exits the whole position', async () => {
    const h = setup();
    await openPosition(h);

    await h.price(497.5); // through the 497.70 stop

    const [closed] = h.ofType('position.closed');
    expect(closed.payload).toMatchObject({ exitReason: 'STOP' });
    expect(closed.payload.realizedPnl).toBeCloseTo(50 * (497.45 - 500.7), 8);
    expect(await h.paper.getPositions()).toEqual([]);
    expect((await h.bookOf()).filter((o) => o.status === 'OPEN')).toEqual([]);
  });

  it('SELL side mirrors: stop above, exits buy back', async () => {
    const h = setup();
    const short = longSignal({
      side: 'SELL',
      entry: 499.35,
      stopLoss: 502.3,
      riskPerShare: 2.95,
      t1: 496.4,
      t2: 494.5,
    });

    await h.approve(short);
    await h.price(500); // above the sell trigger: not yet
    await h.price(499.3); // crosses down and fills at 499.3 (within the 0.1% protection)

    expect(await h.live('S')).toMatchObject({
      side: 'BUY',
      orderType: 'SL-M',
      triggerPrice: 502.3,
    });
    await h.price(502.4); // stop out
    expect(h.ofType('position.closed')[0].payload.exitReason).toBe('STOP');
    expect(h.ofType('position.closed')[0].payload.realizedPnl).toBeLessThan(0);
  });
});

describe('Executor: what-if exit rules (simulator)', () => {
  it.each([
    [undefined, 25],
    [0.2, 10],
  ])('sells the configured share at T1 (%s)', async (t1ExitFrac, sold) => {
    const h = setup(
      t1ExitFrac === undefined
        ? {}
        : {
            rulesConfig: {
              ...rules,
              targets: { ...rules.targets, t1ExitFrac: t1ExitFrac as 0.5 },
            },
          },
    );
    await h.approve(longSignal());
    await h.price(500.7);
    await h.price(503.6);
    const exit = (await h.bookOf()).find((o) => parseTag(o.tag)?.kind === 'T');
    expect(exit?.quantity).toBe(sold);
  });
});

describe('Executor: entry handling', () => {
  it('cancels an unfilled entry at validUntil and emits signal.expired', async () => {
    const h = setup();
    await h.approve(longSignal());
    await h.price(500);

    h.clock.advanceTo(istTime('10:35:01'));
    await h.executor.settle();

    expect(h.ofType('signal.expired')[0].payload).toMatchObject({
      signalId: 'sig-1',
    });
    expect((await h.bookOf())[0].status).toBe('CANCELLED');
    expect(h.executor.stateOf('sig-1')).toBeUndefined();
    expect(h.ofType('position.opened')).toHaveLength(0);
  });

  it('protects every partial fill and cancels the rest at expiry', async () => {
    const h = setup({ fillFraction: 0.5 });
    await h.approve(longSignal(), 40);

    await h.price(500.7); // fills 20
    expect(await h.live('S')).toMatchObject({ quantity: 20 });
    await h.price(500.8); // fills 10 more
    expect(await h.live('S')).toMatchObject({ quantity: 30 });

    h.clock.advanceTo(istTime('10:35:01'));
    await h.executor.settle();

    expect(h.executor.stateOf('sig-1')).toMatchObject({
      state: 'OPEN_FULL',
      openQty: 30,
      entryWorking: false,
    });
    expect(h.ofType('position.opened')).toHaveLength(1);
    expect(h.ofType('signal.expired')).toHaveLength(0);
  });

  it('a rejected entry order is reported as rejected and expires the signal', async () => {
    const h = setup();
    h.broker.failNext('placeOrder', {
      message: 'rejected: insufficient margin',
    });

    await h.approve(longSignal());

    expect(h.ofType('order.updated')[0].payload).toMatchObject({
      kind: 'ENTRY',
      status: 'REJECTED',
    });
    expect(h.ofType('signal.expired')).toHaveLength(1);
    expect(
      h.alerts().some((a) => a.message.includes('insufficient margin')),
    ).toBe(true);
  });

  it.each([
    ['not approved', { approved: false }, 'sig-1'],
    ['zero quantity', { quantity: 0 }, 'sig-1'],
    ['a decision for another signal', { signalId: 'other' }, 'sig-1'],
    ['no correlation id', {}, null],
    ['a different correlation id', {}, 'other'],
  ])('never places an order for %s', async (_name, decision, correlationId) => {
    const h = setup();

    await h.approve(longSignal(), 50, decision, correlationId);

    expect(await h.bookOf()).toEqual([]);
    expect(h.alerts().some((a) => a.level === 'critical')).toBe(true);
  });

  it('ignores a duplicate approval for the same signal (no second order)', async () => {
    const h = setup();

    await h.approve(longSignal());
    await h.approve(longSignal());

    expect(await h.bookOf()).toHaveLength(1);
  });

  it('rejects a second signal with a colliding short id without placing its order', async () => {
    const shortIdSpy = jest
      .spyOn(orderTags, 'shortId')
      .mockReturnValue('aaaaaaaaaaaa');
    try {
      const h = setup();
      await h.approve(longSignal());
      await h.approve(longSignal({ id: 'sig-2', symbol: 'NSE:INFY' }));
      expect(await h.bookOf()).toHaveLength(1);
      expect(
        h
          .ofType('order.updated')
          .some(
            (e) =>
              e.payload.signalId === 'sig-2' && e.payload.status === 'REJECTED',
          ),
      ).toBe(true);
      expect(h.alerts().some((a) => a.message.includes('collision'))).toBe(
        true,
      );
    } finally {
      shortIdSpy.mockRestore();
    }
  });

  it('does not place an order when its durable tag reservation fails', async () => {
    const h = setup({
      tagStore: {
        loadTags: async () => [],
        reserveTag: async () => {
          throw new Error('database unavailable');
        },
      },
    });
    await h.approve(longSignal());
    expect(await h.bookOf()).toEqual([]);
    expect(h.ofType('order.updated')[0].payload.status).toBe('REJECTED');
    expect(
      h.alerts().some((a) => a.message.includes('database unavailable')),
    ).toBe(true);
  });
});

describe('Executor: failures (rules S6, idempotency, retries)', () => {
  it('retries a failing stop placement and keeps the position', async () => {
    const h = setup();
    await h.approve(longSignal());
    h.broker.failNext('placeOrder', {
      times: 2,
      when: (r) => typeof r !== 'string' && parseTag(r.tag)?.kind === 'S',
    });

    await h.price(500.7);

    expect(await h.live('S')).toMatchObject({ quantity: 50 });
    expect(h.executor.stateOf('sig-1')?.state).toBe('OPEN_FULL');
    expect(h.alerts().filter((a) => a.level === 'critical')).toEqual([]);
  });

  it('closes the position at market and raises a critical alert if the stop cannot be placed', async () => {
    const h = setup();
    await h.approve(longSignal());
    h.broker.failNext('placeOrder', {
      times: 10,
      when: (r) => typeof r !== 'string' && parseTag(r.tag)?.kind === 'S',
    });

    await h.price(500.7);

    const [closed] = h.ofType('position.closed');
    expect(closed.payload.exitReason).toBe('UNPROTECTED');
    expect(await h.paper.getPositions()).toEqual([]);
    expect(
      h
        .alerts()
        .some(
          (a) =>
            a.level === 'critical' && a.message.includes('Protective stop'),
        ),
    ).toBe(true);
  });

  it('closes the position if the broker rejects an off-grid protective stop', async () => {
    const h = setup();
    await h.approve(longSignal({ stopLoss: 497.73 }));
    await h.price(500.7);

    expect(h.ofType('position.closed')[0]?.payload.exitReason).toBe(
      'UNPROTECTED',
    );
    expect(await h.paper.getPositions()).toEqual([]);
    expect(
      (await h.bookOf()).some(
        (order) =>
          parseTag(order.tag)?.kind === 'S' && order.reason === 'TICK_SIZE',
      ),
    ).toBe(true);
    expect(h.alerts().some((alert) => alert.level === 'critical')).toBe(true);
  });

  it('re-protects the position when an exit order is rejected, and retries the exit later', async () => {
    const h = setup();
    await openPosition(h);
    h.broker.failNext('placeOrder', {
      times: 3,
      when: (r) =>
        typeof r !== 'string' &&
        ['T', 'X'].includes(parseTag(r.tag)?.kind ?? ''),
    });

    await h.price(503.6); // T1 reached, but the market exit keeps failing

    expect(await h.live('S')).toMatchObject({
      quantity: 50,
      triggerPrice: 497.7,
    }); // full stop restored
    expect(h.executor.stateOf('sig-1')).toMatchObject({
      state: 'OPEN_FULL',
      t1Done: false,
      openQty: 50,
    });
    expect(h.alerts().some((a) => a.level === 'critical')).toBe(true);

    await h.price(503.7); // next tick: T1 is requested again and succeeds
    expect(h.executor.stateOf('sig-1')).toMatchObject({
      state: 'OPEN_HALF_BE',
      openQty: 25,
    });
  });

  it('a retried placement never duplicates an order (same tag)', async () => {
    const h = setup();
    await h.approve(longSignal());
    const gateway = new OrderGateway({
      clock: h.clock,
      broker: h.broker,
      sleep: async () => undefined,
    });
    const request = {
      symbol: SYMBOL,
      side: 'BUY' as const,
      quantity: 50,
      orderType: 'SL' as const,
      triggerPrice: 500.65,
      price: 501.15,
      tag: buildTag(shortId('sig-1'), 'E'),
    };

    const again = await gateway.ensureOrder(request);

    expect(
      (await h.bookOf()).filter((o) => o.tag === request.tag),
    ).toHaveLength(1);
    expect(again.tag).toBe(request.tag);
  });

  it('survives duplicate order updates without double counting fills', async () => {
    const h = setup();
    await h.approve(longSignal());
    const order = (await h.bookOf())[0];

    await h.price(500.7);
    // The broker repeats its last update several times.
    for (let i = 0; i < 3; i += 1)
      h.paper.onTick(tick('10:30:00', { symbol: SYMBOL, price: 500.7 }));
    await h.executor.settle();

    expect(h.executor.stateOf('sig-1')).toMatchObject({
      openQty: 50,
      entryQty: 50,
    });
    expect(order.tag).toBe(buildTag(shortId('sig-1'), 'E'));
    expect(h.ofType('position.opened')).toHaveLength(1);
  });

  it('catches fills whose updates were never delivered at the next reconcile', async () => {
    const h = setup();
    await h.approve(longSignal());
    h.broker.dropUpdates = true;

    await h.price(500.7); // fills at the broker, but we are never told
    expect(h.executor.stateOf('sig-1')?.state).toBe('ENTRY_PENDING');

    h.clock.advanceBy(60_000);
    await h.executor.settle();

    expect(h.executor.stateOf('sig-1')).toMatchObject({
      state: 'OPEN_FULL',
      openQty: 50,
    });
    expect(await h.live('S')).toBeDefined();
  });

  it('puts a missing stop back on reconnect (feed DOWN -> HEALTHY)', async () => {
    const h = setup();
    await openPosition(h);
    const stop = await h.live('S');
    h.broker.dropUpdates = true;
    await h.paper.cancelOrder(stop?.brokerOrderId ?? ''); // cancelled behind our back
    h.broker.dropUpdates = false;

    h.market.emit('feed.health', { state: 'DOWN', staleSymbols: [SYMBOL] });
    h.market.emit('feed.health', { state: 'HEALTHY', staleSymbols: [] });
    await h.executor.settle();

    expect(await h.live('S')).toMatchObject({
      quantity: 50,
      triggerPrice: 497.7,
    });
  });

  it('replaces a stop that the broker cancels while the position is open', async () => {
    const h = setup();
    await openPosition(h);
    const stop = await h.live('S');

    await h.paper.cancelOrder(stop?.brokerOrderId ?? '');
    await h.executor.settle();

    expect(await h.live('S')).toMatchObject({ quantity: 50 });
  });
});

describe('Executor: hard exits', () => {
  it('kill switch: cancels a pending entry, exits open positions, refuses new approvals', async () => {
    const h = setup();
    await openPosition(h);
    await h.approve(longSignal({ id: 'sig-2', symbol: 'NSE:INFY' }));

    h.risk.emit('killswitch.tripped', {
      reason: 'daily loss',
      at: istTime('10:31:00'),
    });
    await h.executor.settle();

    expect(h.ofType('position.closed')[0].payload.exitReason).toBe(
      'KILL_SWITCH',
    );
    expect(await h.paper.getPositions()).toEqual([]);
    expect((await h.bookOf()).filter((o) => o.status === 'OPEN')).toEqual([]);

    await h.approve(longSignal({ id: 'sig-3' }));
    expect(
      (await h.bookOf()).some((o) => o.tag === buildTag(shortId('sig-3'), 'E')),
    ).toBe(false);
    expect(
      h.alerts().some((a) => a.message.includes('Kill switch is on')),
    ).toBe(true);
  });

  it('square-off: exits everything at market and verifies the account is flat', async () => {
    const h = setup();
    await openPosition(h);

    await h.executor.squareOffAll();

    expect(h.ofType('position.closed')[0].payload.exitReason).toBe(
      'SQUARE_OFF',
    );
    expect(await h.paper.getPositions()).toEqual([]);
    h.clock.advanceBy(5 * 60_000);
    await h.executor.settle();
    expect(h.alerts().filter((a) => a.level === 'critical')).toEqual([]);
  });

  it('square-off raises the highest alert if the account is not flat by the deadline', async () => {
    const h = setup();
    await openPosition(h);
    h.broker.failNext('placeOrder', {
      times: 20,
      when: (r) =>
        typeof r !== 'string' &&
        ['T', 'X'].includes(parseTag(r.tag)?.kind ?? ''),
    });

    await h.executor.squareOffAll();
    h.clock.advanceBy(5 * 60_000);
    await h.executor.settle();

    expect(
      h
        .alerts()
        .some((a) => a.level === 'critical' && a.message.includes('Not flat')),
    ).toBe(true);
  });

  it('exits on adverse HIGH-impact news and ignores other news', async () => {
    const h = setup();
    await openPosition(h);
    const news = (impact: 'LOW' | 'HIGH', sentiment: number) =>
      h.hub.forModule('news').emit('news.scored', {
        announcementId: 'n',
        symbol: SYMBOL,
        category: 'LEGAL',
        sentiment,
        impact,
        confidence: 1,
        keyFacts: [],
        summary: '',
        publishedAt: istTime('10:31:00'),
        scoredAt: istTime('10:31:00'),
      });

    news('LOW', -1);
    await h.executor.settle();
    expect(h.ofType('position.closed')).toHaveLength(0);

    news('HIGH', -0.8);
    await h.executor.settle();

    expect(h.ofType('position.closed')[0].payload.exitReason).toBe('NEWS');
  });

  it('exits when a 5m candle closes beyond VWAP against the trade', async () => {
    const h = setup();
    await openPosition(h);

    h.hub.forModule('indicators').emit('indicators.updated', {
      symbol: SYMBOL,
      timeframe: '5m',
      ts: istTime('10:35:00'),
      open: 500,
      high: 500.5,
      low: 497.9,
      close: 498,
      volume: 1_000,
      vwap: 500,
      ema9: 499,
      ema20: 498,
      rsi14: 45,
      atr14: 3,
      volSma20: 1_000,
      volRatio: 1,
      candleBodyPct: 0.5,
      ready: true,
      dirty: false,
    });
    await h.executor.settle();

    expect(h.ofType('position.closed')[0].payload.exitReason).toBe('VWAP_LOST');
  });
});

describe('Executor: next level', () => {
  it('moves the broker stop and the saved target when the target level breaks', async () => {
    const h = setup({
      rulesConfig: {
        ...rules,
        nextLevel: { ...rules.nextLevel, enabled: true },
      },
    });
    h.hub
      .forModule('levels')
      .emit('levels.ready', [
        levels({ symbol: SYMBOL, r1: 510, r2: 520, pdh: 510, pdl: 490 }),
      ]);
    await openPosition(h, longSignal({ t1: 509.5, t2: 509.5 }));
    await h.price(509.6);
    expect(h.ofType('position.closed')).toHaveLength(0);

    h.hub.forModule('indicators').emit('indicators.updated', {
      ...snapshot5m('10:35', { symbol: SYMBOL }),
      open: 509,
      high: 511.5,
      low: 508.8,
      close: 511,
      volRatio: 2,
    });
    await h.executor.settle();

    const updates = h.ofType('position.updated');
    const { stopLoss, t1, t2 } = updates[updates.length - 1].payload;
    expect(stopLoss).toBe(509);
    expect(t2).toBeGreaterThan(511);
    expect(t1).toBe(t2);
    expect((await h.live('S'))?.triggerPrice).toBe(509);
  });
});

describe('Executor: reconciliation', () => {
  it('flags a broker position it did not open, once, and counts it in risk', async () => {
    const h = setup();
    await h.paper.placeOrder({
      symbol: 'NSE:INFY',
      side: 'BUY',
      quantity: 10,
      orderType: 'MARKET',
      marketProtection: -1,
      tag: 'manual',
    });
    h.paper.onTick(tick('10:30:00', { symbol: 'NSE:INFY', price: 1_500 }));

    h.clock.advanceBy(60_000);
    await h.executor.settle();
    h.clock.advanceBy(60_000);
    await h.executor.settle();

    const manual = h
      .ofType('position.opened')
      .filter((e) => e.payload.signalId.startsWith('manual:'));
    expect(manual).toHaveLength(1);
    expect(manual[0].payload).toMatchObject({
      symbol: 'NSE:INFY',
      side: 'BUY',
      quantity: 10,
    });
    expect(
      h.alerts().filter((a) => a.message.includes('Unknown broker position')),
    ).toHaveLength(1);
  });

  it('closes a position locally when the broker says it is flat', async () => {
    const h = setup();
    await openPosition(h);
    h.broker.dropUpdates = true;
    await h.paper.placeOrder({
      symbol: SYMBOL,
      side: 'SELL',
      quantity: 50,
      orderType: 'MARKET',
      marketProtection: -1,
      tag: 'manualexit',
    });
    h.broker.dropUpdates = false;
    const stop = await h.live('S');
    await h.paper.cancelOrder(stop?.brokerOrderId ?? '');

    h.clock.advanceBy(60_000);
    await h.executor.settle();

    expect(h.executor.stateOf('sig-1')?.state ?? 'CLOSED').toBe('CLOSED');
    expect(
      h.alerts().some((a) => a.message.includes('flat at the broker')),
    ).toBe(true);
  });
});

describe('Executor: P&L and recovery', () => {
  it('starts a new date in the same process with zero P&L, no kill switch and the reconcile timer on', async () => {
    const h = setup();
    await openPosition(h);
    h.risk.emit('killswitch.tripped', {
      reason: 'manual',
      at: h.clock.now(),
    });
    await h.executor.settle();
    await h.price(499);
    expect(h.executor.openPositionCount()).toBe(0);
    expect(h.ofType('pnl.updated').at(-1)?.payload.realized).not.toBe(0);

    h.executor.stop();
    h.clock.advanceBy(24 * 60 * 60_000);
    h.executor.start();
    await h.price(500);
    expect(h.ofType('pnl.updated').at(-1)?.payload).toEqual({
      realized: 0,
      unrealized: 0,
    });

    await h.approve(
      longSignal({
        id: 'sig-day-2',
        validUntil: new Date(h.clock.now().getTime() + 300_000),
      }),
    );
    expect(h.executor.stateOf('sig-day-2')?.state).toBe('ENTRY_PENDING');

    const orders = jest.spyOn(h.broker, 'getOrders');
    h.clock.advanceBy(executionConfig.reconcileIntervalMs);
    await h.executor.settle();
    expect(orders).toHaveBeenCalled();
  });

  it('rebuilds the tag mapping and reconciles existing orders after restart without duplicating fills or stops', async () => {
    const mappings = new Map<string, string>();
    const tagStore: SignalTagStore = {
      loadTags: async () =>
        [...mappings].map(([shortId, signalId]) => ({ shortId, signalId })),
      reserveTag: async (signalId, id) => {
        mappings.set(id, signalId);
      },
    };
    const h = setup({ tagStore });
    await openPosition(h);
    const saved = h.ofType('position.opened')[0].payload;
    h.executor.stop();

    const logger = new RecordingLogger();
    const hub = new InProcessBus(h.clock, 'paper', logger);
    const executor = new Executor({
      clock: h.clock,
      bus: hub.forModule('execution'),
      gateway: new OrderGateway({
        clock: h.clock,
        broker: h.broker,
        sleep: async () => undefined,
      }),
      tickSizes: { tickSize: () => 0.05 },
      logger,
      newId: () => 'restart-id',
      tagStore,
      recovery: { loadOpen: async () => [saved] },
    });
    await executor.recover();
    executor.start();
    h.clock.advanceBy(60_000);
    await executor.settle();

    expect(executor.stateOf(saved.signalId)).toMatchObject({
      state: 'OPEN_FULL',
      entryQty: 50,
      openQty: 50,
    });
    expect(await h.bookOf()).toHaveLength(2);
    expect(
      (await h.bookOf()).filter((o) => parseTag(o.tag)?.kind === 'S'),
    ).toHaveLength(1);
    executor.stop();
  });

  it('emits pnl.updated at most once per second', async () => {
    const h = setup();
    await openPosition(h);
    h.clock.advanceBy(1_000);
    const before = h.ofType('pnl.updated').length;

    for (const p of [501, 501.1, 501.2]) {
      h.market.emit('tick', tick('10:30:00', { symbol: SYMBOL, price: p }));
    }
    await h.executor.settle();
    expect(h.ofType('pnl.updated').length).toBe(before + 1);

    h.clock.advanceBy(1_000);
    h.market.emit('tick', tick('10:30:00', { symbol: SYMBOL, price: 502 }));
    await h.executor.settle();

    const last = h.ofType('pnl.updated').at(-1)?.payload;
    expect(h.ofType('pnl.updated').length).toBe(before + 2);
    expect(last?.unrealized).toBeCloseTo(50 * (502 - 500.7), 8);
  });

  it('restores an open position after a restart from the broker and the saved state, and re-protects it', async () => {
    const saved: Position = {
      id: 'pos-9',
      signalId: 'sig-9',
      symbol: SYMBOL,
      side: 'BUY',
      state: 'OPEN_FULL',
      quantity: 50,
      entryPrice: 500.7,
      stopLoss: 497.7,
      t1: 503.6,
      t2: 505.5,
      realizedPnl: 0,
      openedAt: istTime('10:20:00'),
    };
    const h = setup({ recovery: { loadOpen: async () => [saved] } });
    h.paper.onTick(tick('10:30:00', { symbol: SYMBOL, price: 501 }));
    await h.paper.placeOrder({
      symbol: SYMBOL,
      side: 'BUY',
      quantity: 40,
      orderType: 'MARKET',
      marketProtection: -1,
      tag: buildTag(shortId('sig-9'), 'E'),
    });

    await h.executor.recover();

    expect(h.executor.stateOf('sig-9')).toMatchObject({
      state: 'OPEN_FULL',
      openQty: 40,
    });
    expect(await h.live('S')).toMatchObject({
      quantity: 40,
      triggerPrice: 497.7,
      tag: buildTag(shortId('sig-9'), 'S'),
    });
  });

  it('cancels an entry that was left pending by the previous run', async () => {
    const pending: Position = {
      id: 'pos-8',
      signalId: 'sig-8',
      symbol: SYMBOL,
      side: 'BUY',
      state: 'ENTRY_PENDING',
      quantity: 50,
      entryPrice: 0,
      stopLoss: 497.7,
      t1: 503.6,
      t2: 505.5,
      realizedPnl: 0,
      openedAt: istTime('10:20:00'),
    };
    const h = setup({ recovery: { loadOpen: async () => [pending] } });
    await h.paper.placeOrder({
      symbol: SYMBOL,
      side: 'BUY',
      quantity: 50,
      orderType: 'SL',
      triggerPrice: 510,
      price: 511,
      tag: buildTag(shortId('sig-8'), 'E'),
    });

    await h.executor.recover();

    expect((await h.bookOf())[0].status).toBe('CANCELLED');
    expect(h.ofType('signal.expired')[0].payload.signalId).toBe('sig-8');
  });
});
