import type { Candle } from '../types/candle';
import { slotOf, VolumeProfile } from './volumeProfile';

const candle = (
  date: string,
  hhmm: string,
  volume: number,
  dirty = false,
): Candle => {
  const start = new Date(`${date}T${hhmm}:00+05:30`);
  return {
    symbol: 'NSE:TCS',
    timeframe: '5m',
    start,
    end: new Date(start.getTime() + 300_000),
    open: 1,
    high: 1,
    low: 1,
    close: 1,
    volume,
    vwapNumerator: volume,
    tickCount: 1,
    dirty,
    source: 'backfill',
  };
};

describe('VolumeProfile', () => {
  it('names slots by their IST start time', () => {
    expect(slotOf(new Date('2026-12-22T06:10:00Z'))).toBe('11:40');
  });

  it('takes the median volume of each slot over previous sessions', () => {
    const profile = VolumeProfile.build(
      [
        candle('2026-12-17', '11:40', 30_000),
        candle('2026-12-18', '11:40', 40_000),
        candle('2026-12-19', '11:40', 500_000), // a news day: the median ignores it
        candle('2026-12-19', '09:15', 900_000),
      ],
      '2026-12-22',
      10,
    );
    expect(profile.forSlot(new Date('2026-12-22T11:40:00+05:30'))).toEqual({
      median: 40_000,
      sessions: 3,
    });
    expect(profile.forSlot(new Date('2026-12-22T09:15:00+05:30'))).toEqual({
      median: 900_000,
      sessions: 1,
    });
    expect(
      profile.forSlot(new Date('2026-12-22T12:00:00+05:30')),
    ).toBeUndefined();
  });

  it('never uses the day itself or later days (no look-ahead)', () => {
    const profile = VolumeProfile.build(
      [
        candle('2026-12-18', '11:40', 40_000),
        candle('2026-12-22', '11:40', 999_999),
        candle('2026-12-23', '11:40', 999_999),
      ],
      '2026-12-22',
      10,
    );
    expect(profile.forSlot(new Date('2026-12-22T11:40:00+05:30'))).toEqual({
      median: 40_000,
      sessions: 1,
    });
  });

  it('keeps only the latest sessions and skips dirty or empty candles', () => {
    const days = ['2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18'];
    const profile = VolumeProfile.build(
      [
        ...days.map((d, i) => candle(d, '11:40', (i + 1) * 10_000)),
        candle('2026-12-19', '11:40', 1_000_000, true),
        candle('2026-12-19', '11:45', 0),
      ],
      '2026-12-22',
      3, // the 3 latest sessions: 12-17, 12-18, 12-19
    );
    // 12-19's 11:40 is dirty, so only 12-17 and 12-18 count: median of 30k and 40k.
    expect(profile.forSlot(new Date('2026-12-22T11:40:00+05:30'))).toEqual({
      median: 35_000,
      sessions: 2,
    });
    expect(
      profile.forSlot(new Date('2026-12-22T11:45:00+05:30')),
    ).toBeUndefined();
  });
});
