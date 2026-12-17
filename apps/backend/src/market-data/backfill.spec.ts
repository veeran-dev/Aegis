import type { CandleRepaired } from '../types/candle';
import { SimClock } from '../clock/simClock';
import { RecordingLogger } from '../../test/mocks/memoryEventStore';
import {
  CandleBackfiller,
  candlesFromMinuteBars,
  repairRangeFor,
  type HistoricalSource,
  type MinuteBar,
} from './backfill';
import { MemoryCandleRepository } from './candleRepository';

const ist = (time: string) => new Date(`2026-12-17T${time}.000+05:30`);

function bar(time: string, price: number, volume = 100): MinuteBar {
  return {
    start: ist(time),
    open: price,
    high: price + 1,
    low: price - 1,
    close: price,
    volume,
  };
}

/** One bar per minute from `from` (inclusive) for `minutes` minutes. */
function minuteBars(from: string, minutes: number): MinuteBar[] {
  const start = ist(from).getTime();
  return Array.from({ length: minutes }, (_, i) => ({
    ...bar('10:00:00', 100 + i),
    start: new Date(start + i * 60_000),
  }));
}

describe('repairRangeFor', () => {
  it('widens a gap to whole 15-minute buckets', () => {
    expect(
      repairRangeFor({ from: ist('10:02:00'), to: ist('10:07:00') }),
    ).toEqual({ from: ist('10:00:00'), to: ist('10:15:00') });
    expect(
      repairRangeFor({ from: ist('09:58:00'), to: ist('10:03:00') }),
    ).toEqual({ from: ist('09:45:00'), to: ist('10:15:00') });
  });

  it('clamps a gap that starts before the open and ends after the close', () => {
    expect(
      repairRangeFor({ from: ist('08:50:00'), to: ist('09:20:00') }),
    ).toEqual({ from: ist('09:15:00'), to: ist('09:30:00') });
    expect(
      repairRangeFor({ from: ist('15:20:00'), to: ist('16:30:00') }),
    ).toEqual({ from: ist('15:15:00'), to: ist('15:30:00') });
  });

  it('returns null for a gap entirely outside the session', () => {
    expect(
      repairRangeFor({ from: ist('16:00:00'), to: ist('16:10:00') }),
    ).toBeNull();
  });
});

describe('candlesFromMinuteBars', () => {
  it('builds 5m candles from minute bars and skips buckets not yet complete', () => {
    const bars = minuteBars('10:00:00', 7); // 10:00-10:04 complete, 10:05-10:06 partial

    const candles = candlesFromMinuteBars('NSE:TCS', bars, ist('10:06:30'));

    expect(candles).toHaveLength(1);
    expect(candles[0]).toMatchObject({
      timeframe: '5m',
      start: ist('10:00:00'),
      open: 100,
      close: 104,
      high: 105,
      low: 99,
      volume: 500,
      source: 'backfill',
      dirty: false,
    });
    // typical price (h+l+c)/3 == close for these symmetric bars
    expect(candles[0].vwapNumerator).toBeCloseTo(
      (100 + 101 + 102 + 103 + 104) * 100,
    );
  });

  it('ignores bars outside the session', () => {
    expect(
      candlesFromMinuteBars('NSE:TCS', [bar('09:10:00', 100)], ist('11:00:00')),
    ).toEqual([]);
  });
});

describe('CandleBackfiller', () => {
  function setup(source: HistoricalSource, retries = 2) {
    const clock = new SimClock(ist('10:00:00'));
    const repository = new MemoryCandleRepository();
    const repaired: CandleRepaired[] = [];
    const alerts: string[] = [];
    const backfiller = new CandleBackfiller({
      clock,
      source,
      repository,
      emitRepaired: (e) => repaired.push(e),
      alert: (_level, message) => alerts.push(message),
      logger: new RecordingLogger(),
      sleep: async () => undefined,
      config: undefined,
    });
    return { clock, repository, repaired, alerts, backfiller, retries };
  }

  it('waits until the last affected bucket is closed, then repairs and emits candle.repaired', async () => {
    const source: HistoricalSource = {
      minuteBars: jest.fn(async () => minuteBars('10:00:00', 15)),
    };
    const { clock, repository, repaired, backfiller } = setup(source);
    clock.advanceTo(ist('10:04:00'));

    backfiller.scheduleRepair(['NSE:TCS'], {
      from: ist('10:02:00'),
      to: ist('10:04:00'),
    });
    clock.advanceTo(ist('10:05:00'));
    await backfiller.settle();
    expect(source.minuteBars).not.toHaveBeenCalled();

    clock.advanceTo(ist('10:05:17'));
    await backfiller.settle();

    expect(source.minuteBars).toHaveBeenCalledWith(
      'NSE:TCS',
      ist('10:00:00'),
      ist('10:15:00'),
    );
    expect(repository.all('5m')).toHaveLength(1); // only the ended 10:00 bucket
    expect(repaired).toEqual([
      { symbol: 'NSE:TCS', from: ist('10:00:00'), to: ist('10:05:00') },
    ]);
  });

  it('replaces dirty live candles and builds the 15m candle once all three 5m exist', async () => {
    const source: HistoricalSource = {
      minuteBars: async () => minuteBars('10:00:00', 15),
    };
    const { clock, repository, repaired, backfiller } = setup(source);
    await repository.upsert([
      {
        symbol: 'NSE:TCS',
        timeframe: '5m',
        start: ist('10:00:00'),
        end: ist('10:05:00'),
        open: 1,
        high: 1,
        low: 1,
        close: 1,
        volume: 0,
        vwapNumerator: 0,
        tickCount: 0,
        dirty: true,
        source: 'live',
      },
    ]);
    clock.advanceTo(ist('10:16:00'));

    backfiller.scheduleRepair(['NSE:TCS'], {
      from: ist('10:02:00'),
      to: ist('10:12:00'),
    });
    clock.advanceTo(ist('10:20:00'));
    await backfiller.settle();

    const five = repository.all('5m');
    expect(five.map((c) => [c.open, c.dirty, c.source])).toEqual([
      [100, false, 'backfill'],
      [105, false, 'backfill'],
      [110, false, 'backfill'],
    ]);
    expect(repository.all('15m')).toHaveLength(1);
    expect(repaired).toHaveLength(1);
  });

  it('retries a failing source, then alerts without throwing', async () => {
    const source: HistoricalSource = {
      minuteBars: jest.fn(async () => {
        throw new Error('kite down');
      }),
    };
    const { clock, alerts, repaired, backfiller } = setup(source);
    clock.advanceTo(ist('10:06:00'));

    backfiller.scheduleRepair(['NSE:TCS'], {
      from: ist('10:01:00'),
      to: ist('10:02:00'),
    });
    clock.advanceTo(ist('10:10:00'));
    await expect(backfiller.settle()).resolves.toBeUndefined();

    expect(source.minuteBars).toHaveBeenCalledTimes(3); // 1 try + 2 retries
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toContain('kite down');
    expect(repaired).toEqual([]);
  });

  it('treats an empty historical response as a failure so it is retried', async () => {
    let calls = 0;
    const source: HistoricalSource = {
      minuteBars: async () => (++calls < 2 ? [] : minuteBars('10:00:00', 15)),
    };
    const { clock, repaired, alerts, backfiller } = setup(source);
    clock.advanceTo(ist('10:06:00'));

    backfiller.scheduleRepair(['NSE:TCS'], {
      from: ist('10:01:00'),
      to: ist('10:02:00'),
    });
    clock.advanceTo(ist('10:10:00'));
    await backfiller.settle();

    expect(calls).toBe(2);
    expect(alerts).toEqual([]);
    expect(repaired).toHaveLength(1);
  });

  it('does not run repairs that were cancelled by stop()', async () => {
    const source: HistoricalSource = { minuteBars: jest.fn(async () => []) };
    const { clock, backfiller } = setup(source);
    clock.advanceTo(ist('10:04:00'));

    backfiller.scheduleRepair(['NSE:TCS'], {
      from: ist('10:02:00'),
      to: ist('10:04:00'),
    });
    backfiller.stop();
    clock.advanceTo(ist('10:30:00'));
    await backfiller.settle();

    expect(source.minuteBars).not.toHaveBeenCalled();
  });
});
