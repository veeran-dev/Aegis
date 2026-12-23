import { InProcessBus } from '../bus/inProcessBus';
import type { AnyEnvelope, TypedEnvelope } from '../bus/envelope';
import type { BusEventType } from '../bus/events';
import { SimClock } from '../clock/simClock';
import { marketConfig } from '../config/market';
import { MemoryCandleRepository } from '../market-data/candleRepository';
import type { Candle } from '../types/candle';
import { sessionCandles } from '../../test/factories/candle';
import { RecordingLogger } from '../../test/mocks/memoryEventStore';
import { MemorySnapshotStore } from '../../test/mocks/memorySnapshotStore';
import { IndicatorEngine } from './engine';
import { IndicatorSet } from './indicatorSet';
import { VolumeProfile } from './volumeProfile';
import { rules } from '../config/rules';

const ist = (date: string, time: string) =>
  new Date(`${date}T${time}.000+05:30`);

const PREVIOUS_DAYS = ['2026-12-15', '2026-12-16'];
const TODAY = '2026-12-17';

async function setup() {
  const clock = new SimClock(ist(TODAY, '08:30:00'));
  const logger = new RecordingLogger();
  const hub = new InProcessBus(clock, 'paper', logger);
  const repository = new MemoryCandleRepository();
  const store = new MemorySnapshotStore();
  const events: AnyEnvelope[] = [];
  hub.onAny((e) => {
    events.push(e);
  });

  const history5: Candle[] = [];
  PREVIOUS_DAYS.forEach((date, i) => {
    history5.push(
      ...sessionCandles({
        date,
        timeframe: '5m',
        seed: 10 + i,
        startPrice: 100 + i,
      }),
    );
  });
  const history15 = PREVIOUS_DAYS.flatMap((date, i) =>
    sessionCandles({
      date,
      timeframe: '15m',
      seed: 20 + i,
      startPrice: 100 + i,
    }),
  );
  await repository.upsert([...history5, ...history15]);

  const engine = new IndicatorEngine({
    clock,
    bus: hub.forModule('indicators'),
    reader: repository,
    store,
    logger,
  });
  const marketBus = hub.forModule('market-data');
  const ofType = <K extends BusEventType>(type: K): TypedEnvelope<K>[] =>
    events.filter((e) => e.type === type) as TypedEnvelope<K>[];
  return {
    clock,
    engine,
    repository,
    store,
    marketBus,
    ofType,
    logger,
    history5,
  };
}

describe('IndicatorEngine', () => {
  it('is ready at the very first live candle thanks to the previous-day seed', async () => {
    const { clock, engine, marketBus, ofType } = await setup();
    await engine.start(['NSE:TCS']);
    const [first] = sessionCandles({
      date: TODAY,
      timeframe: '5m',
      seed: 99,
      count: 1,
    });

    clock.advanceTo(ist(TODAY, '09:20:02'));
    marketBus.emit('candle.closed', first);
    await engine.settle();

    const updates = ofType('indicators.updated');
    expect(updates).toHaveLength(1);
    expect(updates[0].payload).toMatchObject({
      symbol: 'NSE:TCS',
      timeframe: '5m',
      ready: true,
      dirty: false,
    });
    expect(Number.isFinite(updates[0].payload.ema20)).toBe(true);
    expect(Number.isFinite(updates[0].payload.rsi14)).toBe(true);
  });

  it('matches a single uninterrupted IndicatorSet run over the same candle sequence', async () => {
    const { clock, engine, repository, marketBus, ofType, history5 } =
      await setup();
    await engine.start(['NSE:TCS']);
    const live = sessionCandles({
      date: TODAY,
      timeframe: '5m',
      seed: 7,
      count: 30,
    });

    for (const candle of live) {
      clock.advanceTo(new Date(candle.end.getTime() + 2_000));
      await repository.upsert([candle]);
      marketBus.emit('candle.closed', candle);
    }
    await engine.settle();

    // Same inputs: the seed days, and the volume baseline from earlier sessions.
    const reference = new IndicatorSet(
      'NSE:TCS',
      '5m',
      rules,
      VolumeProfile.build(
        history5,
        TODAY,
        marketConfig.indicators.volumeProfileSessions,
      ),
    );
    const expected = [...history5, ...live]
      .map((c) => reference.update(c))
      .slice(-30);
    const actual = ofType('indicators.updated').map((e) => e.payload);
    expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
  });

  it('serves the last n snapshots and caps history at the configured size', async () => {
    const { clock, engine, marketBus } = await setup();
    await engine.start(['NSE:TCS']);
    const live = sessionCandles({
      date: TODAY,
      timeframe: '5m',
      seed: 5,
      count: 75,
    });

    for (const candle of live) {
      clock.advanceTo(new Date(candle.end.getTime() + 2_000));
      marketBus.emit('candle.closed', candle);
    }
    await engine.settle();

    const last10 = engine.getHistory('NSE:TCS', '5m', 10);
    expect(last10).toHaveLength(10);
    expect(last10[9].ts).toEqual(live[74].end);
    expect(engine.getHistory('NSE:TCS', '5m', 1_000)).toHaveLength(
      marketConfig.indicators.historySize,
    );
    expect(engine.getHistory('NSE:OTHER', '5m', 5)).toEqual([]);
  });

  it('ignores duplicate and older candles and symbols it does not track', async () => {
    const { clock, engine, marketBus, ofType } = await setup();
    await engine.start(['NSE:TCS']);
    const [a, b] = sessionCandles({
      date: TODAY,
      timeframe: '5m',
      seed: 3,
      count: 2,
    });
    clock.advanceTo(ist(TODAY, '09:30:00'));

    marketBus.emit('candle.closed', b);
    marketBus.emit('candle.closed', b); // duplicate
    marketBus.emit('candle.closed', a); // older than the last applied one
    marketBus.emit('candle.closed', { ...a, symbol: 'NSE:INFY' });
    await engine.settle();

    expect(ofType('indicators.updated')).toHaveLength(1);
  });

  it('marks a snapshot dirty when its candle is dirty, then rebuilds clean on candle.repaired', async () => {
    const { clock, engine, repository, marketBus, ofType, store, history5 } =
      await setup();
    await engine.start(['NSE:TCS']);
    const live = sessionCandles({
      date: TODAY,
      timeframe: '5m',
      seed: 11,
      count: 4,
    });
    const dirty = { ...live[1], dirty: true, close: live[1].close + 3 };

    for (const candle of [live[0], dirty, live[2], live[3]]) {
      clock.advanceTo(new Date(candle.end.getTime() + 2_000));
      await repository.upsert([candle]);
      marketBus.emit('candle.closed', candle);
    }
    await engine.settle();
    expect(ofType('indicators.updated').map((e) => e.payload.dirty)).toEqual([
      false,
      true,
      false,
      false,
    ]);

    // The repair replaces the dirty candle with the correct one.
    await repository.upsert([live[1]]);
    marketBus.emit('candle.repaired', {
      symbol: 'NSE:TCS',
      from: live[1].start,
      to: live[1].end,
    });
    await engine.settle();

    const repaired = ofType('indicators.updated')
      .slice(4)
      .map((e) => e.payload)
      .filter((s) => s.timeframe === '5m');
    expect(repaired.map((s) => s.ts)).toEqual(live.slice(1).map((c) => c.end));
    expect(repaired.every((s) => !s.dirty)).toBe(true);

    // Rebuilt values equal a clean run over the seed days plus corrected candles.
    // Same inputs: the seed days, and the volume baseline from earlier sessions.
    const reference = new IndicatorSet(
      'NSE:TCS',
      '5m',
      rules,
      VolumeProfile.build(
        history5,
        TODAY,
        marketConfig.indicators.volumeProfileSessions,
      ),
    );
    const expected = [...history5, ...live].map((c) => reference.update(c));
    const last = repaired[repaired.length - 1];
    expect(last.ema20).toBeCloseTo(expected[expected.length - 1].ema20, 9);
    expect(last.rsi14).toBeCloseTo(expected[expected.length - 1].rsi14, 9);
    expect(store.rows.get(`NSE:TCS|5m|${live[1].end.getTime()}`)?.dirty).toBe(
      false,
    );
  });

  it('still emits and alerts when persistence fails', async () => {
    const { clock, engine, store, marketBus, ofType } = await setup();
    await engine.start(['NSE:TCS']);
    store.failing = true;
    const [first] = sessionCandles({
      date: TODAY,
      timeframe: '5m',
      seed: 1,
      count: 1,
    });

    clock.advanceTo(ist(TODAY, '09:20:02'));
    marketBus.emit('candle.closed', first);
    await engine.settle();

    expect(ofType('indicators.updated')).toHaveLength(1);
    expect(
      ofType('system.alert').some((e) => e.payload.message.includes('persist')),
    ).toBe(true);
  });

  it('builds both 5m and 15m state independently', async () => {
    const { clock, engine, marketBus, ofType } = await setup();
    await engine.start(['NSE:TCS']);
    const [c15] = sessionCandles({
      date: TODAY,
      timeframe: '15m',
      seed: 2,
      count: 1,
    });

    clock.advanceTo(ist(TODAY, '09:31:00'));
    marketBus.emit('candle.closed', c15);
    await engine.settle();

    expect(
      ofType('indicators.updated').map((e) => e.payload.timeframe),
    ).toEqual(['15m']);
    expect(engine.getHistory('NSE:TCS', '15m', 1)[0].ready).toBe(true);
  });
});
