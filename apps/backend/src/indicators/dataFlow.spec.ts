import { InProcessBus } from '../bus/inProcessBus';
import type { AnyEnvelope, TypedEnvelope } from '../bus/envelope';
import type { BusEventType } from '../bus/events';
import { SimClock } from '../clock/simClock';
import { LevelsService } from '../levels/service';
import { MemoryCandleRepository } from '../market-data/candleRepository';
import { MarketPipeline } from '../market-data/marketPipeline';
import { sessionCandles } from '../../test/factories/candle';
import { kiteTickEvent } from '../../test/factories/tick';
import { RecordingLogger } from '../../test/mocks/memoryEventStore';
import { MemoryLevelsStore } from '../../test/mocks/memoryLevelsStore';
import { MemorySnapshotStore } from '../../test/mocks/memorySnapshotStore';
import { IndicatorEngine } from './engine';

const ist = (time: string, date = '2026-12-17') =>
  new Date(`${date}T${time}.000+05:30`);
const SYMBOL = 'NSE:TCS';

/** Market data -> Levels + Indicators, wired only through the event bus. */
async function wire() {
  const clock = new SimClock(ist('08:15:00'));
  const logger = new RecordingLogger();
  const hub = new InProcessBus(clock, 'replay', logger);
  const repository = new MemoryCandleRepository();
  const events: AnyEnvelope[] = [];
  hub.onAny((e) => {
    events.push(e);
  });

  // Previous trading days already stored by the history loader.
  for (const [i, date] of ['2026-12-15', '2026-12-16'].entries()) {
    await repository.upsert([
      ...sessionCandles({
        date,
        timeframe: '5m',
        symbol: SYMBOL,
        seed: 30 + i,
      }),
      ...sessionCandles({
        date,
        timeframe: '15m',
        symbol: SYMBOL,
        seed: 40 + i,
      }),
    ]);
  }
  await repository.upsertDaily(
    Array.from({ length: 25 }, (_, i) => ({
      symbol: SYMBOL,
      tradeDate: new Date(
        ist('12:00:00', '2026-12-16').getTime() - (24 - i) * 86_400_000,
      )
        .toISOString()
        .slice(0, 10),
      open: 100,
      high: 110,
      low: 100,
      close: 105,
      volume: 1_000,
    })),
  );

  const pipeline = new MarketPipeline({
    clock,
    bus: hub.forModule('market-data'),
    repository,
    logger,
  });
  const indicators = new IndicatorEngine({
    clock,
    bus: hub.forModule('indicators'),
    reader: repository,
    store: new MemorySnapshotStore(),
    logger,
  });
  const levels = new LevelsService({
    clock,
    bus: hub.forModule('levels'),
    daily: repository,
    intraday: repository,
    store: new MemoryLevelsStore(),
    logger,
  });
  const ofType = <K extends BusEventType>(type: K): TypedEnvelope<K>[] =>
    events.filter((e) => e.type === type) as TypedEnvelope<K>[];
  return { clock, pipeline, indicators, levels, ofType };
}

describe('market data -> levels and indicators', () => {
  it('has levels before the open, indicators ready at the first candle, and the opening range at 09:30', async () => {
    const { clock, pipeline, indicators, levels, ofType } = await wire();

    // 08:15 pre-market: levels from stored history, indicators seeded.
    const ready = await levels.run([SYMBOL]);
    await indicators.start([SYMBOL]);
    expect(ready).toHaveLength(1);
    expect(ofType('levels.ready')).toHaveLength(1);

    // Live session: one tick every ~20 s from 09:14:30 to 09:36.
    pipeline.start([SYMBOL]);
    pipeline.handleEvent({ type: 'status', status: 'connected' });
    let volume = 0;
    for (
      let seconds = 9 * 3600 + 14 * 60 + 30;
      seconds <= 9 * 3600 + 36 * 60;
      seconds += 20
    ) {
      const at = `${String(Math.floor(seconds / 3600)).padStart(
        2,
        '0',
      )}:${String(Math.floor((seconds % 3600) / 60)).padStart(2, '0')}:${String(
        seconds % 60,
      ).padStart(2, '0')}`;
      volume += 25;
      clock.advanceTo(ist(at));
      pipeline.handleEvent(
        kiteTickEvent(at, {
          lastPrice: 105 + Math.sin(seconds / 300) * 2,
          volume,
        }),
      );
    }
    clock.advanceTo(ist('09:40:00'));
    await pipeline.settle();
    await indicators.settle();
    await levels.settle();

    const firstFive = ofType('indicators.updated').find(
      (e) => e.payload.timeframe === '5m',
    );
    expect(firstFive?.payload.ts).toEqual(ist('09:20:00')); // first candle 09:15-09:20
    expect(firstFive?.payload.ready).toBe(true);
    expect(firstFive?.payload.dirty).toBe(false);

    const firstFifteen = ofType('indicators.updated').find(
      (e) => e.payload.timeframe === '15m',
    );
    expect(firstFifteen?.payload.ts).toEqual(ist('09:30:00'));
    expect(firstFifteen?.payload.ready).toBe(true);

    const [update] = ofType('levels.updated');
    expect(update.payload[0]).toMatchObject({ symbol: SYMBOL });
    expect(update.payload[0].orh).toBeGreaterThan(
      update.payload[0].orl as number,
    );
    // Pre-market levels were emitted before any candle, the update after 09:30.
    expect(update.ts >= '2026-12-17T09:30:00').toBe(true);
  });
});
