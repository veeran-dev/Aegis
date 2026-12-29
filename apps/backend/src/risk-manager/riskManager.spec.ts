import { InProcessBus } from '../bus/inProcessBus';
import type { AnyEnvelope, TypedEnvelope } from '../bus/envelope';
import type { BusEventType } from '../bus/events';
import { SimClock } from '../clock/simClock';
import type { NewsScore } from '../types/news';
import type { Order, Position } from '../types/order';
import { istTime, riskMarket, riskSignal } from '../../test/factories/risk';
import { RecordingLogger } from '../../test/mocks/memoryEventStore';
import { MemoryDailyStateStore } from '../../test/mocks/memoryDailyStateStore';
import type { MarginProvider, Quote, QuoteProvider } from './ports';
import { RiskManager } from './riskManager';

function setup(
  options: {
    margin?: MarginProvider;
    restricted?: boolean;
    sectorOf?: (symbol: string) => string | undefined;
    groupOf?: (symbol: string) => string | undefined;
  } = {},
) {
  const clock = new SimClock(istTime('10:29:50'));
  const logger = new RecordingLogger();
  const hub = new InProcessBus(clock, 'paper', logger);
  const events: AnyEnvelope[] = [];
  hub.onAny((e) => {
    events.push(e);
  });
  const store = new MemoryDailyStateStore();
  const quotes: QuoteProvider = {
    quote: (): Quote | undefined => riskMarket().quote,
  };
  const manager = new RiskManager({
    clock,
    bus: hub.forModule('risk-manager'),
    quotes,
    margin: options.margin ?? { availableMargin: async () => 100_000 },
    restricted: { isRestricted: () => options.restricted ?? false },
    store,
    logger,
    // By default every stock is its own sector, so nothing is related.
    sectorOf: options.sectorOf ?? ((symbol) => symbol),
    groupOf: options.groupOf ?? (() => undefined),
  });
  const signals = hub.forModule('signal-engine');
  const exec = hub.forModule('execution');
  const feed = hub.forModule('market-data');
  const news = hub.forModule('news');
  const ofType = <K extends BusEventType>(type: K): TypedEnvelope<K>[] =>
    events.filter((e) => e.type === type) as TypedEnvelope<K>[];
  return {
    clock,
    manager,
    store,
    signals,
    exec,
    feed,
    news,
    ofType,
    hub,
    logger,
  };
}

type Harness = ReturnType<typeof setup>;

/** Simulates a restart: the new process sees what the old one persisted. */
function carryOver(from: Harness, to: Harness): void {
  const state = from.store.rows.get('2026-12-17');
  if (!state) throw new Error('nothing was persisted');
  to.store.rows.set('2026-12-17', state);
}

async function started(options?: Parameters<typeof setup>[0]) {
  const h = setup(options);
  await h.manager.start();
  h.feed.emit('feed.health', { state: 'HEALTHY', staleSymbols: [] });
  return h;
}

const position = (overrides: Partial<Position> = {}): Position =>
  ({
    id: 'pos-1',
    signalId: 'sig-1',
    symbol: 'NSE:TCS',
    side: 'BUY',
    state: 'OPEN_FULL',
    quantity: 50,
    entryPrice: 1_000,
    stopLoss: 992,
    t1: 1_008,
    t2: 1_016,
    realizedPnl: 0,
    openedAt: istTime('10:31:00'),
    ...overrides,
  } as Position);

async function decide(h: Harness, overrides = {}) {
  const signal = riskSignal(overrides);
  h.signals.emit('signal.created', signal, { correlationId: signal.id });
  await h.manager.settle();
  return signal;
}

describe('RiskManager decisions', () => {
  it('approves a healthy signal and emits risk.approved with the correlation id', async () => {
    const h = await started();

    await decide(h);

    const [approved] = h.ofType('risk.approved');
    expect(approved.correlationId).toBe('sig-1');
    expect(approved.payload.decision).toMatchObject({
      approved: true,
      quantity: 50,
    });
    expect(approved.source).toBe('risk-manager');
    expect(h.ofType('risk.rejected')).toHaveLength(0);
  });

  it.each([
    ['same sector', 'IT', undefined, false],
    ['different sectors', 'BANK', undefined, true],
    ['different sectors, same group', 'BANK', 'TATA', false],
    ['unknown sector', undefined, undefined, false],
  ])(
    'two signals in one candle, %s: the pending order counts',
    async (_name, second, group, approved) => {
      const h = await started({
        sectorOf: (symbol) => (symbol === 'NSE:TCS' ? 'IT' : second),
        groupOf: () => group,
      });
      const signals = ['NSE:TCS', 'NSE:INFY'].map((symbol, i) =>
        riskSignal({ id: `sig-${i}`, symbol }),
      );
      for (const s of signals)
        h.signals.emit('signal.created', s, { correlationId: s.id });
      await h.manager.settle();

      expect(h.ofType('risk.approved')).toHaveLength(approved ? 2 : 1);
      const failed = h
        .ofType('risk.rejected')
        .flatMap((e) => e.payload.decision.checks.filter((c) => !c.passed));
      expect(failed.map((c) => c.id)).toEqual(approved ? [] : ['SECTOR_LIMIT']);
    },
  );

  it('a stock with an unknown sector may trade while nothing else is open', async () => {
    const h = await started({ sectorOf: () => undefined });
    await decide(h);
    expect(h.ofType('risk.approved')).toHaveLength(1);
  });

  it('a waiting entry uses capital, and gives it back when it expires', async () => {
    const h = await started();
    const send = async (id: string, symbol: string) => {
      const s = riskSignal({ id, symbol });
      h.signals.emit('signal.created', s, { correlationId: id });
      await h.manager.settle();
      const all = [...h.ofType('risk.approved'), ...h.ofType('risk.rejected')];
      const decision = all.find((e) => e.payload.signal.id === id)?.payload
        .decision;
      return decision?.checks.find((c) => c.id === 'CAPITAL_AVAILABLE')?.detail;
    };

    expect(await send('a', 'NSE:TCS')).toContain('₹200000.00');
    const [first] = h.ofType('risk.approved');
    const { signal, decision } = first.payload;
    const left = 200_000 - decision.quantity * signal.entry;
    expect(await send('b', 'NSE:SBIN')).toContain(`₹${left.toFixed(2)}`);
    for (const signalId of ['a', 'b'])
      h.signals.emit('signal.expired', { signalId, reason: 'test' });
    expect(await send('c', 'NSE:LT')).toContain('₹200000.00');
  });

  it('rejects and lists every failed check', async () => {
    const h = await started({ restricted: true });
    h.feed.emit('feed.health', { state: 'DOWN', staleSymbols: ['NSE:TCS'] });

    await decide(h);

    const [rejected] = h.ofType('risk.rejected');
    expect(rejected.payload.decision.approved).toBe(false);
    expect(rejected.payload.decision.quantity).toBe(0);
    expect(
      rejected.payload.decision.checks
        .filter((c) => !c.passed)
        .map((c) => c.id),
    ).toEqual(['ASM_GSM', 'FEED_HEALTH']);
    expect(h.ofType('risk.approved')).toHaveLength(0);
  });

  it('rejects when margin cannot be read (never approves on unknown margin)', async () => {
    const h = await started({
      margin: {
        availableMargin: async () => Promise.reject(new Error('broker down')),
      },
    });

    await decide(h);

    const [rejected] = h.ofType('risk.rejected');
    expect(
      rejected.payload.decision.checks.find((c) => c.id === 'MARGIN_AVAILABLE')
        ?.passed,
    ).toBe(false);
  });

  it('rejects with FEED_HEALTH before the first feed report', async () => {
    const h = setup();
    await h.manager.start();

    await decide(h);

    expect(
      h
        .ofType('risk.rejected')[0]
        .payload.decision.checks.find((c) => c.id === 'FEED_HEALTH')?.passed,
    ).toBe(false);
  });

  it('uses HIGH-impact news from news.scored in the decision', async () => {
    const h = await started();
    h.news.emit('news.scored', {
      announcementId: 'n1',
      symbol: 'NSE:TCS',
      category: 'LEGAL',
      sentiment: -0.9,
      impact: 'HIGH',
      confidence: 0.9,
      keyFacts: [],
      summary: 'adverse order',
      publishedAt: istTime('10:15:00'),
      scoredAt: istTime('10:16:00'),
    } as NewsScore);

    await decide(h);

    expect(
      h
        .ofType('risk.rejected')[0]
        .payload.decision.checks.find((c) => c.id === 'HIGH_IMPACT_NEWS')
        ?.passed,
    ).toBe(false);
  });

  it('decides signals one at a time, in order', async () => {
    const h = await started();
    h.signals.emit('signal.created', riskSignal({ id: 'a', symbol: 'NSE:A' }));
    h.signals.emit('signal.created', riskSignal({ id: 'b', symbol: 'NSE:B' }));
    await h.manager.settle();

    expect(h.ofType('risk.approved').map((e) => e.payload.signal.id)).toEqual([
      'a',
      'b',
    ]);
  });
});

describe('pending approvals hold their slot', () => {
  it('two signals cannot both be approved past the open-position limit', async () => {
    const h = await started();

    h.signals.emit('signal.created', riskSignal({ id: 'a', symbol: 'NSE:A' }));
    h.signals.emit('signal.created', riskSignal({ id: 'b', symbol: 'NSE:B' }));
    h.signals.emit('signal.created', riskSignal({ id: 'c', symbol: 'NSE:C' }));
    await h.manager.settle();

    // MAX_OPEN_POSITIONS is 2: the third is rejected while the first two are pending
    expect(h.ofType('risk.approved').map((e) => e.payload.signal.id)).toEqual([
      'a',
      'b',
    ]);
    expect(h.ofType('risk.rejected')[0].payload.signal.id).toBe('c');
    expect(
      h
        .ofType('risk.rejected')[0]
        .payload.decision.checks.find((c) => c.id === 'MAX_OPEN_POSITIONS')
        ?.passed,
    ).toBe(false);
  });

  it('rejects a second signal for the same symbol while the first is pending', async () => {
    const h = await started();
    await decide(h, { id: 'a' });

    await decide(h, { id: 'b' });

    expect(
      h
        .ofType('risk.rejected')[0]
        .payload.decision.checks.find((c) => c.id === 'ONE_POSITION_PER_SYMBOL')
        ?.passed,
    ).toBe(false);
  });

  it.each([
    [
      'signal.expired',
      (h: Harness) =>
        h.exec.emit('signal.expired', { signalId: 'a', reason: 'validUntil' }),
    ],
    [
      'the entry order being cancelled',
      (h: Harness) =>
        h.exec.emit('order.updated', {
          id: 'o1',
          signalId: 'a',
          kind: 'ENTRY',
          status: 'CANCELLED',
          symbol: 'NSE:A',
        } as Order),
    ],
  ])('frees the slot on %s', async (_name, release) => {
    const h = await started();
    await decide(h, { id: 'a', symbol: 'NSE:A' });
    await decide(h, { id: 'b', symbol: 'NSE:B' });

    release(h);
    await decide(h, { id: 'c', symbol: 'NSE:C' });

    expect(h.ofType('risk.approved').map((e) => e.payload.signal.id)).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  it('frees the slot when the signal validity ends (safety net timer)', async () => {
    const h = await started();
    await decide(h, {
      id: 'a',
      symbol: 'NSE:A',
      validUntil: istTime('10:32:00'),
    });
    await decide(h, {
      id: 'b',
      symbol: 'NSE:B',
      validUntil: istTime('10:35:00'),
    });

    h.clock.advanceTo(istTime('10:32:01'));
    await decide(h, {
      id: 'c',
      symbol: 'NSE:C',
      createdAt: istTime('10:32:01'),
      validUntil: istTime('10:37:00'),
    });

    expect(h.ofType('risk.approved').map((e) => e.payload.signal.id)).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  it('converts the pending slot into an open position when the entry fills', async () => {
    const h = await started();
    await decide(h, { id: 'a' });

    h.exec.emit('position.opened', position({ signalId: 'a' }));
    await decide(h, { id: 'b', symbol: 'NSE:OTHER' });

    // one open position, nothing pending: a second symbol is still allowed
    expect(h.ofType('risk.approved').map((e) => e.payload.signal.id)).toEqual([
      'a',
      'b',
    ]);
  });
});

describe('kill switch', () => {
  it('trips on the daily loss limit, announces it, and then rejects everything', async () => {
    const h = await started();

    h.exec.emit('pnl.updated', { realized: -3_000, unrealized: -1_000 }); // 2% of 2,00,000 = 4,000
    await decide(h);

    const [tripped] = h.ofType('killswitch.tripped');
    expect(tripped.payload.reason).toBe('daily loss limit');
    expect(h.manager.isKillSwitchOn).toBe(true);
    expect(
      h
        .ofType('risk.rejected')[0]
        .payload.decision.checks.find((c) => c.id === 'KILL_SWITCH')?.passed,
    ).toBe(false);
    expect(
      h.ofType('system.alert').some((e) => e.payload.level === 'critical'),
    ).toBe(true);
  });

  it('does not trip just below the limit', async () => {
    const h = await started();

    h.exec.emit('pnl.updated', { realized: -3_999, unrealized: 0 });

    expect(h.manager.isKillSwitchOn).toBe(false);
  });

  it('trips on the loss streak', async () => {
    const h = await started();

    for (let i = 0; i < 3; i += 1) {
      h.exec.emit(
        'position.opened',
        position({ id: `p${i}`, signalId: `s${i}`, symbol: `NSE:S${i}` }),
      );
      h.exec.emit(
        'position.closed',
        position({
          id: `p${i}`,
          signalId: `s${i}`,
          symbol: `NSE:S${i}`,
          realizedPnl: -100,
          exitReason: 'STOP',
        }),
      );
    }

    expect(h.ofType('killswitch.tripped')[0]?.payload.reason).toBe(
      'loss streak limit',
    );
  });

  it('a winning trade resets the streak', async () => {
    const h = await started();
    const close = (i: number, pnl: number) => {
      h.exec.emit(
        'position.opened',
        position({ id: `p${i}`, symbol: `NSE:S${i}`, signalId: `s${i}` }),
      );
      h.exec.emit(
        'position.closed',
        position({
          id: `p${i}`,
          symbol: `NSE:S${i}`,
          signalId: `s${i}`,
          realizedPnl: pnl,
        }),
      );
    };

    close(1, -100);
    close(2, -100);
    close(3, 150);
    close(4, -100);
    close(5, -100);

    expect(h.manager.isKillSwitchOn).toBe(false);
  });

  it('counts a trade whose profit the charges use up as a loss', async () => {
    const h = await started();
    // ₹50,000 position: about ₹53 of charges.
    for (let i = 0; i < 3; i += 1) {
      const trade = { id: `p${i}`, signalId: `s${i}`, symbol: `NSE:S${i}` };
      h.exec.emit('position.opened', position(trade));
      h.exec.emit('position.closed', position({ ...trade, realizedPnl: 20 }));
    }

    expect(h.ofType('killswitch.tripped')[0]?.payload.reason).toBe(
      'loss streak limit',
    );
  });

  it('counts charges in the daily loss limit', async () => {
    const h = await started();
    h.exec.emit('position.opened', position());
    // The limit is ₹4,000: ₹3,960 is below it, with charges it is above.
    h.exec.emit('position.closed', position({ realizedPnl: -3_960 }));
    h.exec.emit('pnl.updated', { realized: -3_960, unrealized: 0 });

    expect(h.ofType('killswitch.tripped')[0]?.payload.reason).toBe(
      'daily loss limit',
    );
  });

  it('trips after repeated broker rejections (each order counted once)', async () => {
    const h = await started();
    const rejected = (id: string) =>
      h.exec.emit('order.updated', {
        id,
        signalId: 's',
        kind: 'STOP',
        status: 'REJECTED',
        symbol: 'NSE:TCS',
      } as Order);

    rejected('o1');
    rejected('o1'); // duplicate update of the same order
    rejected('o2');
    expect(h.manager.isKillSwitchOn).toBe(false);
    rejected('o3');

    expect(h.ofType('killswitch.tripped')[0].payload.reason).toBe(
      'repeated broker order rejections',
    );
  });

  it('trips when the feed stays DOWN for 60 s with an open position', async () => {
    const h = await started();
    h.exec.emit('position.opened', position());

    h.feed.emit('feed.health', { state: 'DOWN', staleSymbols: ['NSE:TCS'] });
    h.clock.advanceBy(59_000);
    expect(h.manager.isKillSwitchOn).toBe(false);
    h.clock.advanceBy(1_000);

    expect(h.ofType('killswitch.tripped')[0].payload.reason).toBe(
      'market feed down with open positions',
    );
  });

  it('does not trip if the feed recovers in time, or if nothing is open', async () => {
    const h = await started();
    h.exec.emit('position.opened', position());
    h.feed.emit('feed.health', { state: 'DOWN', staleSymbols: [] });
    h.clock.advanceBy(30_000);
    h.feed.emit('feed.health', { state: 'HEALTHY', staleSymbols: [] });
    h.clock.advanceBy(120_000);
    expect(h.manager.isKillSwitchOn).toBe(false);

    h.exec.emit('position.closed', position());
    h.feed.emit('feed.health', { state: 'DOWN', staleSymbols: [] });
    h.clock.advanceBy(120_000);

    expect(h.manager.isKillSwitchOn).toBe(false);
  });

  it('can be tripped manually and announces it once', async () => {
    const h = await started();

    h.manager.tripManually('operator command');
    h.manager.tripManually('again');

    expect(h.ofType('killswitch.tripped')).toHaveLength(1);
    expect(h.ofType('killswitch.tripped')[0].payload.reason).toContain(
      'operator command',
    );
  });

  it('is persisted, so a restart keeps it tripped and tells the other modules', async () => {
    const first = await started();
    first.exec.emit('pnl.updated', { realized: -5_000, unrealized: 0 });
    await new Promise((resolve) => setImmediate(resolve));
    expect(first.store.rows.get('2026-12-17')?.killSwitch).toBe(true);

    const second = setup();
    carryOver(first, second);
    await second.manager.start();

    expect(second.manager.isKillSwitchOn).toBe(true);
    expect(second.ofType('killswitch.tripped')[0].payload.reason).toBe(
      'daily loss limit',
    );
  });

  it('restores trades, loss streak and P&L after a restart', async () => {
    const first = await started();
    first.exec.emit('position.opened', position());
    first.exec.emit('position.closed', position({ realizedPnl: -100 }));
    await new Promise((resolve) => setImmediate(resolve));

    const second = setup();
    carryOver(first, second);
    await second.manager.start();
    second.feed.emit('feed.health', { state: 'HEALTHY', staleSymbols: [] });
    await decide(second, { id: 'x' });

    expect(second.store.rows.get('2026-12-17')).toMatchObject({
      tradesTaken: 1,
      lossesInARow: 1,
    });
    expect(second.ofType('risk.approved')).toHaveLength(1);
  });

  it('keeps the loss of before a restart when Execution starts from zero', async () => {
    const first = await started();
    first.exec.emit('position.opened', position());
    first.exec.emit('position.closed', position({ realizedPnl: -3_000 }));
    await new Promise((resolve) => setImmediate(resolve));
    const saved = first.store.rows.get('2026-12-17')?.realizedPnl ?? 0;
    expect(saved).toBeLessThan(-3_000);

    const second = setup();
    carryOver(first, second);
    await second.manager.start();
    second.exec.emit('pnl.updated', { realized: 0, unrealized: 0 });
    expect(second.manager.isKillSwitchOn).toBe(false);
    second.exec.emit('pnl.updated', { realized: -1_000, unrealized: 0 });

    expect(second.manager.isKillSwitchOn).toBe(true);
  });

  it('starts a new date in the same process with clean limits', async () => {
    const h = await started();
    for (let i = 0; i < 5; i += 1) {
      const trade = { id: `p${i}`, signalId: `s${i}`, symbol: 'NSE:TCS' };
      h.exec.emit('position.opened', position(trade));
      h.exec.emit(
        'position.closed',
        position({ ...trade, realizedPnl: -900, exitReason: 'STOP' }),
      );
    }
    h.exec.emit('pnl.updated', { realized: -4_500, unrealized: 0 });
    expect(h.manager.isKillSwitchOn).toBe(true);
    h.manager.stop();

    // The same date again changes nothing.
    await h.manager.start();
    expect(h.manager.isKillSwitchOn).toBe(true);

    h.clock.advanceBy(24 * 60 * 60_000);
    await h.manager.start();
    h.exec.emit('pnl.updated', { realized: 0, unrealized: 0 });
    h.feed.emit('feed.health', { state: 'HEALTHY', staleSymbols: [] });

    expect(h.manager.isKillSwitchOn).toBe(false);
    const now = h.clock.now().getTime();
    await decide(h, {
      id: 'tuesday',
      createdAt: new Date(now),
      validUntil: new Date(now + 300_000),
    });
    expect(h.ofType('risk.rejected')).toHaveLength(0);
    expect(h.ofType('risk.approved')).toHaveLength(1);
  });

  it('keeps a position that is still open on a new date', async () => {
    const h = await started();
    h.exec.emit('position.opened', position());
    h.clock.advanceBy(24 * 60 * 60_000);
    await h.manager.start();
    h.feed.emit('feed.health', { state: 'HEALTHY', staleSymbols: [] });
    await decide(h, { id: 'again' });

    const checks = h.ofType('risk.rejected')[0].payload.decision.checks;
    expect(checks.find((c) => c.id === 'ONE_POSITION_PER_SYMBOL')?.passed).toBe(
      false,
    );
  });

  it('a failing database raises an alert but never blocks decisions or the trip', async () => {
    const h = await started();
    h.store.failing = true;

    h.exec.emit('pnl.updated', { realized: -5_000, unrealized: 0 });
    await new Promise((resolve) => setImmediate(resolve));

    expect(h.manager.isKillSwitchOn).toBe(true);
    expect(
      h
        .ofType('system.alert')
        .some(
          (e) =>
            e.payload.level === 'critical' &&
            e.payload.message.includes('not persisted'),
        ),
    ).toBe(true);
  });
});

describe('cooldown after a stop-out', () => {
  it('rejects a new signal on the same symbol within 15 minutes of a stop-out', async () => {
    const h = await started();
    h.exec.emit('position.opened', position());
    h.exec.emit(
      'position.closed',
      position({
        exitReason: 'STOP',
        realizedPnl: -100,
        closedAt: istTime('10:29:00'),
      }),
    );

    await decide(h, { id: 'again' });

    expect(
      h
        .ofType('risk.rejected')[0]
        .payload.decision.checks.find((c) => c.id === 'COOLDOWN')?.passed,
    ).toBe(false);
  });
});
