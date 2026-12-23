import { describe, expect, it } from 'vitest';
import type { Candle, StockTimeline, TimelineEvent } from './api';
import { bucketStart, candleIndex, clockRange, istToday, overlayPrices, placeMarkers, span } from './timeline';

const ist = (hhmm: string) => new Date(`2026-12-22T${hhmm}:00+05:30`).toISOString();

const candle = (hhmm: string): Candle => ({
  start: ist(hhmm), end: ist(hhmm), open: 1, high: 2, low: 0.5, close: 1.5,
  volume: 1, volumeComplete: true, tickCount: 1, closed: true,
});

// 09:15, 09:20, (gap at 09:25), 09:30, 09:35
const candles = ['09:15', '09:20', '09:30', '09:35'].map(candle);

const event = (fields: Partial<TimelineEvent>): TimelineEvent => ({
  id: 'e', kind: 'near_miss', at: ist('09:30'), candle: ist('09:30'),
  title: 't', details: [], tone: 'warn', ...fields,
});

describe('timeline helpers', () => {
  it('buckets instants into 5m and 15m candles', () => {
    expect(new Date(bucketStart(ist('09:37'), '5m')).toISOString()).toBe(ist('09:35'));
    expect(new Date(bucketStart(ist('09:37'), '15m')).toISOString()).toBe(ist('09:30'));
  });

  it('finds the candle for an instant, falling back over gaps', () => {
    expect(candleIndex(ist('09:20'), candles, '5m')).toBe(1);
    expect(candleIndex(ist('09:25'), candles, '5m')).toBe(1); // gap: previous candle
    expect(candleIndex(ist('09:36'), candles, '5m')).toBe(3);
    expect(candleIndex(ist('09:10'), candles, '5m')).toBe(-1);
  });

  it('places only events with markers and stacks those on one candle', () => {
    const placed = placeMarkers(
      [
        event({ id: 'a', marker: 'bias' }),
        event({ id: 'b', marker: 'near_miss' }),
        event({ id: 'c', marker: undefined, kind: 'checks' }),
        event({ id: 'd', marker: 'news', candle: ist('09:00') }), // before the chart
      ],
      candles,
      '5m',
    );
    expect(placed.map((m) => [m.event.id, m.index, m.slot])).toEqual([
      ['a', 2, 0],
      ['b', 2, 1],
    ]);
  });

  it('spans a position from entry to exit, or to the last candle while open', () => {
    expect(span(ist('09:20'), ist('09:31'), candles, '5m')).toEqual([1, 2]);
    expect(span(ist('09:20'), undefined, candles, '5m')).toEqual([1, 3]);
    expect(span(ist('09:00'), undefined, candles, '5m')).toBeUndefined();
  });

  it('collects prices the chart must fit', () => {
    const timeline = {
      symbol: 'NSE:TMCV', date: '2026-12-22', funnel: {}, events: [event({ marker: 'entry', price: 409.45 })],
      overlays: { positions: [{ side: 'SELL', entry: 409.45, stop: 412, t1: 405.75, t2: 402, from: ist('10:00') }] },
    } satisfies StockTimeline;
    expect(overlayPrices(timeline)).toEqual([409.45, 412, 405.75, 409.45]);
    expect(overlayPrices(undefined)).toEqual([]);
  });

  it('formats IST dates and clock ranges', () => {
    expect(istToday(new Date('2026-12-22T19:00:00Z'))).toBe('2026-12-23');
    expect(clockRange(event({ at: ist('09:30') }))).toBe('09:30');
    expect(clockRange(event({ at: ist('09:30'), until: ist('10:10') }))).toBe('09:30–10:10');
  });
});
