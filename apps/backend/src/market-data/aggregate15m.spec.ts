import { candle5m } from '../../test/factories/candle';
import {
  FifteenMinuteAggregator,
  aggregateComplete15m,
  mergeTo15m,
} from './aggregate15m';

const trio = () => [
  candle5m('09:15', { open: 100, high: 103, low: 99, close: 102, volume: 10 }),
  candle5m('09:20', { open: 102, high: 108, low: 101, close: 107, volume: 20 }),
  candle5m('09:25', { open: 107, high: 109, low: 98, close: 99, volume: 30 }),
];

describe('15m aggregation', () => {
  it('merges three 5m candles: first open, extreme high/low, last close, summed volume', () => {
    const merged = mergeTo15m(trio());

    expect(merged).toMatchObject({
      timeframe: '15m',
      open: 100,
      high: 109,
      low: 98,
      close: 99,
      volume: 60,
      vwapNumerator: 3_000,
      tickCount: 15,
      dirty: false,
      source: 'live',
    });
    expect(merged.start).toEqual(trio()[0].start);
    expect(merged.end.getTime() - merged.start.getTime()).toBe(15 * 60_000);
  });

  it('is dirty when any part is dirty and backfill when any part is backfill', () => {
    const parts = trio();
    parts[1] = { ...parts[1], dirty: true, source: 'backfill' };

    expect(mergeTo15m(parts)).toMatchObject({
      dirty: true,
      source: 'backfill',
    });
  });

  describe('FifteenMinuteAggregator', () => {
    it('emits only when the third 5m candle of the bucket arrives', () => {
      const aggregator = new FifteenMinuteAggregator();
      const [a, b, c] = trio();

      expect(aggregator.add(a)).toBeNull();
      expect(aggregator.add(b)).toBeNull();
      expect(aggregator.add(c)?.volume).toBe(60);
    });

    it('skips a bucket with a missing 5m candle and recovers on the next bucket', () => {
      const aggregator = new FifteenMinuteAggregator();
      aggregator.add(candle5m('09:20'));
      const incomplete = aggregator.add(candle5m('09:25'));
      aggregator.add(candle5m('09:30'));
      aggregator.add(candle5m('09:35'));

      const next = aggregator.add(candle5m('09:40'));

      expect(incomplete).toBeNull();
      expect(next?.start).toEqual(candle5m('09:30').start);
      expect(aggregator.skippedBuckets()).toBe(1);
    });

    it('keeps symbols separate', () => {
      const aggregator = new FifteenMinuteAggregator();
      aggregator.add(candle5m('09:15', { symbol: 'NSE:TCS' }));
      aggregator.add(candle5m('09:15', { symbol: 'NSE:INFY' }));
      aggregator.add(candle5m('09:20', { symbol: 'NSE:TCS' }));

      expect(
        aggregator.add(candle5m('09:25', { symbol: 'NSE:TCS' })),
      ).not.toBeNull();
      expect(
        aggregator.add(candle5m('09:25', { symbol: 'NSE:INFY' })),
      ).toBeNull();
    });
  });

  it('aggregateComplete15m returns only complete buckets, in order, from unordered input', () => {
    const input = [candle5m('09:40'), ...trio().reverse(), candle5m('09:30')];

    const result = aggregateComplete15m(input);

    expect(result).toHaveLength(1);
    expect(result[0].start).toEqual(trio()[0].start);
  });
});
