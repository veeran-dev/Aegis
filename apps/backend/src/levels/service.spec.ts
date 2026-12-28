import { InProcessBus } from '../bus/inProcessBus';
import type { AnyEnvelope, TypedEnvelope } from '../bus/envelope';
import type { BusEventType } from '../bus/events';
import { SimClock } from '../clock/simClock';
import { MemoryCandleRepository } from '../market-data/candleRepository';
import type { Candle, DailyCandle } from '../types/candle';
import { sessionCandles } from '../../test/factories/candle';
import { RecordingLogger } from '../../test/mocks/memoryEventStore';
import { MemoryLevelsStore } from '../../test/mocks/memoryLevelsStore';
import { rules, type RulesConfig } from '../config/rules';
import { LevelsService } from './service';

const ist = (time: string, date = '2026-12-17') =>
  new Date(`${date}T${time}.000+05:30`);

function dailyHistory(symbol: string, count = 25): DailyCandle[] {
  return Array.from({ length: count }, (_, i) => {
    const day = new Date(
      ist('12:00:00', '2026-12-16').getTime() - (count - 1 - i) * 86_400_000,
    );
    return {
      symbol,
      tradeDate: day.toISOString().slice(0, 10),
      open: 100,
      high: 110,
      low: 100,
      close: 105,
      volume: 1_000,
    };
  });
}

async function setup(
  symbols = ['NSE:TCS', 'NSE:INFY'],
  planRules?: RulesConfig,
) {
  const clock = new SimClock(ist('08:15:00'));
  const logger = new RecordingLogger();
  const hub = new InProcessBus(clock, 'paper', logger);
  const repository = new MemoryCandleRepository();
  const store = new MemoryLevelsStore();
  const events: AnyEnvelope[] = [];
  hub.onAny((e) => {
    events.push(e);
  });
  for (const symbol of symbols) {
    await repository.upsertDaily(dailyHistory(symbol));
    await repository.upsert(
      sessionCandles({ date: '2026-12-16', timeframe: '5m', symbol, seed: 5 }),
    );
  }
  const service = new LevelsService({
    clock,
    bus: hub.forModule('levels'),
    daily: repository,
    intraday: repository,
    store,
    logger,
    planRules,
  });
  const marketBus = hub.forModule('market-data');
  const ofType = <K extends BusEventType>(type: K): TypedEnvelope<K>[] =>
    events.filter((e) => e.type === type) as TypedEnvelope<K>[];
  return { clock, service, repository, store, marketBus, ofType };
}

function openingCandles(symbol: string, dirty = false): Candle[] {
  return sessionCandles({
    date: '2026-12-17',
    timeframe: '5m',
    symbol,
    seed: 3,
    count: 3,
    startPrice: 105,
  }).map((c) => ({ ...c, dirty }));
}

describe('LevelsService', () => {
  it('computes levels for every symbol, stores them and emits levels.ready', async () => {
    const { service, store, ofType } = await setup();

    const ready = await service.run(['NSE:TCS', 'NSE:INFY']);

    expect(ready.map((s) => s.symbol)).toEqual(['NSE:TCS', 'NSE:INFY']);
    expect(ready[0]).toMatchObject({
      tradeDate: '2026-12-17',
      pdh: 110,
      pdl: 100,
      pdc: 105,
      dayType: 'TREND_LIKELY',
    });
    expect(Number.isFinite(ready[0].atr5)).toBe(true);
    expect(store.saved).toHaveLength(2);
    expect(ofType('levels.ready')).toHaveLength(1);
    expect(ofType('levels.ready')[0].payload).toHaveLength(2);
  });

  it('adds the past breaks only when the ranked table is on', async () => {
    const planRules: RulesConfig = {
      ...rules,
      morningPlan: { ...rules.morningPlan, stopAtrDaily: 0.1 },
      planRank: { ...rules.planRank, enabled: true },
    };
    for (const [used, breaks] of [
      [undefined, undefined],
      [rules, undefined],
      [planRules, 1],
    ] as const) {
      const { service, repository } = await setup(['NSE:TCS'], used);
      const last = dailyHistory('NSE:TCS').slice(-1)[0];
      await repository.upsertDaily([{ ...last, high: 111 }]);
      const [ready] = await service.run(['NSE:TCS']);
      expect(ready.pastBreaks?.breaks).toBe(breaks);
    }
  });

  it('excludes a symbol with missing history and alerts instead of guessing', async () => {
    const { service, ofType } = await setup(['NSE:TCS']);

    const ready = await service.run(['NSE:TCS', 'NSE:NODATA']);

    expect(ready.map((s) => s.symbol)).toEqual(['NSE:TCS']);
    expect(service.get('NSE:NODATA')).toBeUndefined();
    const alerts = ofType('system.alert').map((e) => e.payload);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].level).toBe('error');
    expect(alerts[0].message).toContain('NSE:NODATA');
  });

  it('excludes a symbol whose previous-day 5m candles are missing', async () => {
    const { service, repository, ofType } = await setup(['NSE:TCS']);
    await repository.upsertDaily(dailyHistory('NSE:BARE'));

    const ready = await service.run(['NSE:TCS', 'NSE:BARE']);

    expect(ready.map((s) => s.symbol)).toEqual(['NSE:TCS']);
    expect(ofType('system.alert')[0].payload.message).toContain('5m candles');
  });

  it('adds the opening range when the third 5m candle closes, and only then', async () => {
    const { clock, service, repository, marketBus, ofType } = await setup([
      'NSE:TCS',
    ]);
    await service.run(['NSE:TCS']);
    const opening = openingCandles('NSE:TCS');
    await repository.upsert(opening);

    clock.advanceTo(ist('09:25:02'));
    marketBus.emit('candle.closed', opening[1]);
    await service.settle();
    expect(ofType('levels.updated')).toHaveLength(0);

    clock.advanceTo(ist('09:30:02'));
    marketBus.emit('candle.closed', opening[2]);
    await service.settle();

    const [update] = ofType('levels.updated');
    const [snapshot] = update.payload;
    expect(snapshot.orh).toBeCloseTo(
      Math.max(...opening.map((c) => c.high)),
      10,
    );
    expect(snapshot.orl).toBeCloseTo(
      Math.min(...opening.map((c) => c.low)),
      10,
    );
    expect(snapshot.orSize).toBeCloseTo(
      Math.max(...opening.map((c) => c.high)) -
        Math.min(...opening.map((c) => c.low)),
      10,
    );
    expect(snapshot.gapPct).toBeCloseTo(
      ((opening[0].open - 105) / 105) * 100,
      10,
    );
    expect(service.get('NSE:TCS')?.orh).toBe(snapshot.orh);
  });

  it('waits for the repair when the opening candles are dirty, then updates once', async () => {
    const { clock, service, repository, marketBus, ofType } = await setup([
      'NSE:TCS',
    ]);
    await service.run(['NSE:TCS']);
    const dirty = openingCandles('NSE:TCS', true);
    await repository.upsert(dirty);

    clock.advanceTo(ist('09:30:02'));
    marketBus.emit('candle.closed', dirty[2]);
    await service.settle();
    expect(ofType('levels.updated')).toHaveLength(0);
    expect(ofType('system.alert').some((e) => e.payload.level === 'warn')).toBe(
      true,
    );

    await repository.upsert(openingCandles('NSE:TCS', false));
    marketBus.emit('candle.repaired', {
      symbol: 'NSE:TCS',
      from: dirty[0].start,
      to: dirty[2].end,
    });
    await service.settle();
    expect(ofType('levels.updated')).toHaveLength(1);

    // A second identical repair changes nothing, so nothing is re-emitted.
    marketBus.emit('candle.repaired', {
      symbol: 'NSE:TCS',
      from: dirty[0].start,
      to: dirty[2].end,
    });
    await service.settle();
    expect(ofType('levels.updated')).toHaveLength(1);
  });

  it('ignores repairs outside the opening window and symbols without levels', async () => {
    const { clock, service, repository, marketBus, ofType } = await setup([
      'NSE:TCS',
    ]);
    await service.run(['NSE:TCS']);
    await repository.upsert(openingCandles('NSE:TCS'));
    clock.advanceTo(ist('11:00:00'));

    marketBus.emit('candle.repaired', {
      symbol: 'NSE:TCS',
      from: ist('10:00:00'),
      to: ist('10:15:00'),
    });
    marketBus.emit('candle.closed', {
      ...openingCandles('NSE:OTHER')[2],
      symbol: 'NSE:OTHER',
    });
    await service.settle();

    expect(ofType('levels.updated')).toHaveLength(0);
  });
});
