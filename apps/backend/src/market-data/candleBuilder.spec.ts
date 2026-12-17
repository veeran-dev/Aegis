import { SimClock } from '../clock/simClock';
import { tick } from '../../test/factories/tick';
import type { Candle } from '../types/candle';
import type { NormalizedTick } from '../types/tick';
import { CandleBuilder } from './candleBuilder';
import { TickCleaner } from './tickCleaner';

const ist = (time: string) => new Date(`2026-12-17T${time}.000+05:30`);

function setup(symbols: string[] = ['NSE:TCS']) {
  const clock = new SimClock(ist('09:14:00'));
  const cleaner = new TickCleaner();
  const candles: Candle[] = [];
  const builder = new CandleBuilder(clock, (candle) => candles.push(candle));
  builder.start(symbols);
  const feed = (next: NormalizedTick) => {
    clock.advanceTo(next.ts);
    const result = cleaner.clean(next);
    if (result.ok) builder.ingest(result.tick, result.volumeDelta);
  };
  return { clock, builder, candles, feed };
}

const times = (candles: Candle[]) =>
  candles.map((c) => c.start.toISOString().slice(11, 16));

describe('CandleBuilder', () => {
  it('builds OHLCV, tick count and VWAP numerator for a bucket', () => {
    const { clock, candles, feed } = setup();

    feed(tick('09:15:01', { price: 100, cumVolume: 1_000 }));
    feed(tick('09:16:00', { price: 103, cumVolume: 1_010 }));
    feed(tick('09:17:00', { price: 99, cumVolume: 1_030 }));
    feed(tick('09:19:00', { price: 101, cumVolume: 1_040 }));
    clock.advanceTo(new Date(ist('09:20:00').getTime() + 1_500));

    expect(candles).toHaveLength(1);
    expect(candles[0]).toMatchObject({
      symbol: 'NSE:TCS',
      timeframe: '5m',
      open: 100,
      high: 103,
      low: 99,
      close: 101,
      volume: 40,
      tickCount: 4,
      vwapNumerator: 103 * 10 + 99 * 20 + 101 * 10,
      dirty: false,
      source: 'live',
    });
    expect(candles[0].start).toEqual(ist('09:15:00'));
    expect(candles[0].end).toEqual(ist('09:20:00'));
  });

  it('does not close before bucketEnd + 1.5 s, then closes on the timer', () => {
    const { clock, candles, feed } = setup();
    feed(tick('09:15:01', { cumVolume: 100 }));

    clock.advanceTo(new Date(ist('09:20:00').getTime() + 1_499));
    expect(candles).toHaveLength(0);

    clock.advanceBy(1);
    expect(candles).toHaveLength(1);
  });

  it('closes on a later-bucket tick and never emits the same bucket twice', () => {
    const { clock, candles, feed } = setup();
    feed(tick('09:15:01', { cumVolume: 100 }));

    feed(tick('09:20:00', { price: 105, cumVolume: 110 }));
    expect(times(candles)).toEqual(['03:45']);

    clock.advanceTo(ist('09:21:00'));
    expect(times(candles)).toEqual(['03:45']);
  });

  it('drops a late tick for an already closed bucket and counts it', () => {
    const { builder, clock, candles, feed } = setup();
    feed(tick('09:15:01', { price: 100, cumVolume: 100 }));
    clock.advanceTo(ist('09:20:02'));

    builder.ingest(tick('09:19:59', { price: 150 }), 5);

    expect(candles[0].high).toBe(100);
    expect(builder.stats().lateTicks).toBe(1);
  });

  it('emits a flat zero-volume candle for an empty bucket after a previous close', () => {
    const { clock, candles, feed } = setup();
    feed(tick('09:15:01', { price: 100, cumVolume: 100 }));
    feed(tick('09:17:00', { price: 102, cumVolume: 120 }));

    clock.advanceTo(ist('09:25:02'));

    expect(times(candles)).toEqual(['03:45', '03:50']);
    expect(candles[1]).toMatchObject({
      open: 102,
      high: 102,
      low: 102,
      close: 102,
      volume: 0,
      tickCount: 0,
    });
  });

  it('fills several empty buckets when the next tick arrives much later', () => {
    const { candles, feed } = setup();
    feed(tick('09:15:01', { price: 100, cumVolume: 100 }));

    feed(tick('09:36:00', { price: 110, cumVolume: 150 }));

    expect(times(candles)).toEqual(['03:45', '03:50', '03:55', '04:00']);
    expect(
      candles.slice(1).every((c) => c.volume === 0 && c.close === 100),
    ).toBe(true);
  });

  it('creates no candle for a symbol that never ticked', () => {
    const { clock, candles, feed } = setup(['NSE:TCS', 'NSE:INFY']);
    feed(tick('09:15:01', { cumVolume: 100 }));

    clock.advanceTo(ist('09:30:02'));

    expect(candles.every((c) => c.symbol === 'NSE:TCS')).toBe(true);
  });

  it('ignores ticks outside the 09:15-15:30 session', () => {
    const { builder, clock, candles, feed } = setup();

    feed(tick('09:14:59', { cumVolume: 100 }));
    feed(tick('09:15:01', { cumVolume: 110 }));
    feed(tick('15:30:00', { cumVolume: 200 }));
    clock.advanceTo(ist('15:31:00'));

    expect(builder.stats().outsideSessionTicks).toBe(2);
    expect(candles).toHaveLength(75); // 09:15 .. 15:25 inclusive
    expect(candles[0].volume).toBe(10); // pre-open tick set the baseline
  });

  it('closes the 15:25 bucket at 15:30:01.5 and stops scheduling', () => {
    const { clock, candles, feed } = setup();
    feed(tick('15:26:00', { price: 100, cumVolume: 100 }));

    clock.advanceTo(new Date(ist('15:30:00').getTime() + 1_499));
    const before = candles.length;
    clock.advanceBy(1);

    expect(candles.length).toBe(before + 1);
    expect(candles[candles.length - 1].start).toEqual(ist('15:25:00'));
    clock.advanceTo(ist('16:00:00'));
    expect(candles.length).toBe(before + 1);
  });

  it('arms its first timer correctly when started mid-session', () => {
    const clock = new SimClock(ist('10:02:00'));
    const candles: Candle[] = [];
    const builder = new CandleBuilder(clock, (c) => candles.push(c));
    builder.start(['NSE:TCS']);
    const cleaner = new TickCleaner();
    for (const t of [
      tick('10:02:30', { cumVolume: 100 }),
      tick('10:03:00', { cumVolume: 150, price: 101 }),
    ]) {
      clock.advanceTo(t.ts);
      const r = cleaner.clean(t);
      if (r.ok) builder.ingest(r.tick, r.volumeDelta);
    }

    clock.advanceTo(ist('10:05:02'));

    expect(candles).toHaveLength(1);
    expect(candles[0].start).toEqual(ist('10:00:00'));
  });

  describe('feed gaps', () => {
    it('flags the open bucket and candles closed during the gap as dirty', () => {
      const { builder, clock, candles, feed } = setup();
      feed(tick('09:15:01', { price: 100, cumVolume: 100 }));
      feed(tick('09:16:00', { price: 101, cumVolume: 110 }));

      builder.markFeedDown(ist('09:17:00'));
      clock.advanceTo(ist('09:31:00'));

      expect(candles.map((c) => c.dirty)).toEqual([true, true, true]);
    });

    it('returns the gap on recovery and keeps the recovery bucket dirty, later ones clean', () => {
      const { builder, clock, candles, feed } = setup();
      feed(tick('09:15:01', { price: 100, cumVolume: 100 }));
      clock.advanceTo(ist('09:21:00'));
      builder.markFeedDown(ist('09:21:00'));
      clock.advanceTo(ist('09:27:00'));

      const gap = builder.markFeedUp(ist('09:27:00'));
      feed(tick('09:27:30', { price: 104, cumVolume: 150 }));
      feed(tick('09:31:00', { price: 105, cumVolume: 160 }));
      clock.advanceTo(ist('09:36:00'));

      expect(gap).toEqual({ from: ist('09:21:00'), to: ist('09:27:00') });
      const byStart = new Map(candles.map((c) => [times([c])[0], c.dirty]));
      expect(byStart.get('03:45')).toBe(false); // ended before the drop
      expect(byStart.get('03:50')).toBe(true); // flat, closed during the gap
      expect(byStart.get('03:55')).toBe(true); // contains the recovery
      expect(byStart.get('04:00')).toBe(false); // fully after recovery
    });

    it('returns null when recovering without a recorded gap', () => {
      const { builder } = setup();

      expect(builder.markFeedUp(ist('09:30:00'))).toBeNull();
    });

    it('flags a late start as incomplete only through the bucket in progress', () => {
      const { builder, clock, candles, feed } = setup();
      builder.markIncompleteThrough(ist('09:17:00'));
      feed(tick('09:17:10', { cumVolume: 100 }));
      feed(tick('09:21:00', { cumVolume: 150 }));
      clock.advanceTo(ist('09:26:00'));

      expect(candles.map((c) => c.dirty)).toEqual([true, false]);
    });
  });

  describe('exchange day open/high/low', () => {
    it('widens the candle to a new exchange day high/low reached between ticks', () => {
      const { clock, candles, feed } = setup();
      feed(
        tick('09:15:01', {
          price: 100,
          cumVolume: 100,
          dayHigh: 100,
          dayLow: 99,
        }),
      );
      feed(
        tick('09:16:00', {
          price: 101,
          cumVolume: 110,
          dayHigh: 104,
          dayLow: 97,
        }),
      );
      feed(
        tick('09:17:00', {
          price: 100,
          cumVolume: 120,
          dayHigh: 104,
          dayLow: 97,
        }),
      );
      clock.advanceTo(ist('09:21:00'));

      expect(candles[0]).toMatchObject({ high: 104, low: 97, close: 100 });
    });

    it('does not widen on the first observation, and tracks extremes seen before the open', () => {
      const { clock, candles, feed } = setup();
      feed(
        tick('09:14:59', {
          price: 100,
          cumVolume: 50,
          dayHigh: 110,
          dayLow: 90,
        }),
      );
      feed(
        tick('09:15:01', {
          price: 100,
          cumVolume: 60,
          dayHigh: 110,
          dayLow: 90,
        }),
      );
      clock.advanceTo(ist('09:21:00'));

      expect(candles[0]).toMatchObject({ high: 100, low: 100 });
    });

    it('uses the exchange open only for the 09:15 opening bucket', () => {
      const { clock, candles, feed } = setup();
      feed(tick('09:15:02', { price: 101, cumVolume: 100, dayOpen: 99.5 }));
      feed(tick('09:20:02', { price: 103, cumVolume: 110, dayOpen: 99.5 }));
      clock.advanceTo(ist('09:26:00'));

      expect(candles[0]).toMatchObject({ open: 99.5, low: 99.5, high: 101 });
      expect(candles[1]).toMatchObject({ open: 103 });
    });
  });

  it('is deterministic: the same ticks give identical candles', () => {
    const run = () => {
      const { clock, candles, feed } = setup();
      for (let i = 0; i < 120; i += 1) {
        const second = 15 * 60 + i * 7;
        const hh = String(9 + Math.floor(second / 3600)).padStart(2, '0');
        const mm = String(Math.floor((second % 3600) / 60)).padStart(2, '0');
        const ss = String(second % 60).padStart(2, '0');
        feed(
          tick(`${hh}:${mm}:${ss}`, {
            price: 100 + (i % 7),
            cumVolume: i * 13,
          }),
        );
      }
      clock.advanceTo(ist('16:00:00'));
      return JSON.stringify(candles);
    };

    expect(run()).toBe(run());
  });
});
