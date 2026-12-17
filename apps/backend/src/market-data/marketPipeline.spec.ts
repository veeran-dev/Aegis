import { InProcessBus } from '../bus/inProcessBus';
import type { AnyEnvelope, TypedEnvelope } from '../bus/envelope';
import type { BusEventType } from '../bus/events';
import { SimClock } from '../clock/simClock';
import { kiteTickEvent } from '../../test/factories/tick';
import { RecordingLogger } from '../../test/mocks/memoryEventStore';
import { CandleBackfiller, type MinuteBar } from './backfill';
import {
  MemoryCandleRepository,
  type CandleRepository,
} from './candleRepository';
import { MarketPipeline } from './marketPipeline';

const ist = (time: string) => new Date(`2026-12-17T${time}.000+05:30`);

function minuteBars(from: string, minutes: number): MinuteBar[] {
  const start = ist(from).getTime();
  return Array.from({ length: minutes }, (_, i) => ({
    start: new Date(start + i * 60_000),
    open: 100,
    high: 101,
    low: 99,
    close: 100,
    volume: 50,
  }));
}

function setup(
  options: {
    startAt?: string;
    repository?: CandleRepository;
    bars?: MinuteBar[];
  } = {},
) {
  const clock = new SimClock(ist(options.startAt ?? '09:14:00'));
  const logger = new RecordingLogger();
  const hub = new InProcessBus(clock, 'paper', logger);
  const events: AnyEnvelope[] = [];
  hub.onAny((e) => {
    events.push(e);
  });
  const memory = new MemoryCandleRepository();
  const repository = options.repository ?? memory;
  const source = {
    minuteBars: jest.fn(
      async () => options.bars ?? minuteBars('09:15:00', 375),
    ),
  };
  const bus = hub.forModule('market-data');
  const backfiller = new CandleBackfiller({
    clock,
    source,
    repository,
    emitRepaired: (e) => bus.emit('candle.repaired', e),
    alert: (level, message) => bus.emit('system.alert', { level, message }),
    logger,
    sleep: async () => undefined,
  });
  const pipeline = new MarketPipeline({
    clock,
    bus,
    repository,
    logger,
    repairs: backfiller,
  });
  // `events` holds the union of all envelopes; `type` selects one member.
  const ofType = <K extends BusEventType>(type: K): TypedEnvelope<K>[] =>
    events.filter((e) => e.type === type) as TypedEnvelope<K>[];
  const feed = (at: string, price: number, volume: number) => {
    clock.advanceTo(ist(at));
    pipeline.handleEvent(kiteTickEvent(at, { lastPrice: price, volume }));
  };
  return {
    clock,
    pipeline,
    backfiller,
    memory,
    events,
    ofType,
    feed,
    source,
  };
}

describe('MarketPipeline', () => {
  it('turns ticks into persisted 5m and 15m candles, emitted once and in order', async () => {
    const { clock, pipeline, memory, ofType, feed } = setup();
    pipeline.start(['NSE:TCS']);
    pipeline.handleEvent({ type: 'status', status: 'connected' });

    feed('09:15:01', 100, 1_000);
    feed('09:17:00', 102, 1_100);
    feed('09:22:00', 101, 1_150);
    feed('09:27:00', 103, 1_200);
    clock.advanceTo(ist('09:35:00'));
    await pipeline.settle();

    const closed = ofType('candle.closed').map((e) => e.payload);
    expect(
      closed.map(
        (c) => `${c.timeframe}@${c.start.toISOString().slice(11, 16)}`,
      ),
    ).toEqual(['5m@03:45', '5m@03:50', '5m@03:55', '15m@03:45']);
    expect(memory.all('15m')).toHaveLength(1);
    expect(memory.all('5m')).toHaveLength(3);
  });

  it('emits only cleaned ticks and counts what it drops', () => {
    const { pipeline, ofType, feed } = setup();
    pipeline.start(['NSE:TCS']);

    feed('09:15:01', 100, 1_000);
    feed('09:15:01', 100, 1_000); // duplicate
    feed('09:15:02', 101, 1_010);
    pipeline.handleEvent(kiteTickEvent('09:15:00', { volume: 900 })); // out of order
    pipeline.handleEvent(
      kiteTickEvent('09:15:03', { exchangeTimestamp: null }),
    );

    expect(ofType('tick')).toHaveLength(2);
    expect(pipeline.stats()).toMatchObject({
      ticksAccepted: 2,
      ticksWithoutExchangeTime: 1,
      ticksDropped: { duplicate: 1, out_of_order: 1, invalid: 0 },
    });
  });

  it('publishes feed health: DOWN until connected, then HEALTHY', () => {
    const { pipeline, ofType } = setup();
    pipeline.start(['NSE:TCS']);
    pipeline.handleEvent({ type: 'status', status: 'connecting' });
    pipeline.handleEvent({ type: 'status', status: 'connected' });

    const states = ofType('feed.health').map((e) => e.payload.state);

    expect(states).toEqual(['DOWN', 'HEALTHY']);
  });

  it('flags candles dirty across a reconnect, raises an alert and repairs them via backfill', async () => {
    const { clock, pipeline, backfiller, memory, ofType, feed, source } =
      setup();
    pipeline.start(['NSE:TCS']);
    pipeline.handleEvent({ type: 'status', status: 'connected' });
    feed('09:15:01', 100, 1_000);
    feed('09:19:00', 101, 1_050);
    clock.advanceTo(ist('09:21:00'));

    pipeline.handleEvent({ type: 'status', status: 'reconnecting' });
    clock.advanceTo(ist('09:31:00'));
    pipeline.handleEvent({ type: 'status', status: 'connected' });
    feed('09:31:10', 105, 1_300);
    clock.advanceTo(ist('09:36:00'));
    await pipeline.settle();

    const dirtyFlags = ofType('candle.closed').map((e) => [
      e.payload.timeframe,
      e.payload.start.toISOString().slice(11, 16),
      e.payload.dirty,
    ]);
    expect(dirtyFlags).toEqual([
      ['5m', '03:45', false],
      ['5m', '03:50', true],
      ['5m', '03:55', true],
      ['15m', '03:45', true],
      ['5m', '04:00', true],
    ]);
    expect(ofType('system.alert').map((e) => e.payload.level)).toContain(
      'warn',
    );

    clock.advanceTo(ist('09:37:00')); // gap's last bucket (09:30) closed + delay
    await backfiller.settle();

    expect(source.minuteBars).toHaveBeenCalledTimes(1);
    expect(ofType('candle.repaired')).toHaveLength(1);
    expect(memory.all('5m').every((c) => !c.dirty)).toBe(true);
  });

  it('still emits a candle and alerts when persistence fails', async () => {
    const failing: CandleRepository = {
      upsert: async () => {
        throw new Error('db down');
      },
      clearDirty: async () => undefined,
    };
    const { clock, pipeline, ofType, feed } = setup({ repository: failing });
    pipeline.start(['NSE:TCS']);
    feed('09:15:01', 100, 1_000);

    clock.advanceTo(ist('09:21:00'));
    await pipeline.settle();

    expect(ofType('candle.closed')).toHaveLength(1);
    expect(
      ofType('system.alert').some((e) => e.payload.message.includes('db down')),
    ).toBe(true);
  });

  it('catches up a late start: incomplete partial candle, repair from the open', async () => {
    const { clock, pipeline, backfiller, ofType, feed, source } = setup({
      startAt: '10:02:00',
    });
    pipeline.start(['NSE:TCS']);
    pipeline.handleEvent({ type: 'status', status: 'connected' });
    feed('10:02:30', 100, 1_000);
    feed('10:03:30', 101, 1_050);

    clock.advanceTo(ist('10:06:00'));
    await pipeline.settle();
    expect(ofType('candle.closed')[0].payload.dirty).toBe(true);

    clock.advanceTo(ist('10:06:30'));
    await backfiller.settle();

    expect(source.minuteBars).toHaveBeenCalledWith(
      'NSE:TCS',
      ist('09:15:00'),
      ist('10:15:00'),
    );
    expect(ofType('candle.repaired')).toHaveLength(1);
  });

  it('is deterministic: replaying the same events gives identical bus output', async () => {
    const run = async () => {
      const { clock, pipeline, ofType, feed } = setup();
      pipeline.start(['NSE:TCS']);
      pipeline.handleEvent({ type: 'status', status: 'connected' });
      for (let i = 0; i < 200; i += 1) {
        const s = 15 * 60 + i * 11;
        const at = `${String(9 + Math.floor(s / 3600)).padStart(
          2,
          '0',
        )}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(
          s % 60,
        ).padStart(2, '0')}`;
        feed(at, 100 + (i % 9), i * 7);
      }
      clock.advanceTo(ist('10:30:00'));
      await pipeline.settle();
      return JSON.stringify(ofType('candle.closed').map((e) => e.payload));
    };

    expect(await run()).toBe(await run());
  });
});
