import { rules } from '../config/rules';
import { volumeRatio } from './volumeRatio';

// The 11:40-11:45 candle: snapshots are stamped with the candle end.
const snap = (
  fields: { volRatioTod?: number; volTodSessions?: number } = {},
) => ({
  ts: new Date('2026-12-22T11:45:00+05:30'),
  timeframe: '5m' as const,
  volRatio: 0.71,
  volRatioTod: 1.5,
  volTodSessions: 10,
  ...fields,
});

const timeOfDay = {
  ...rules,
  volume: { ...rules.volume, basis: 'TIME_OF_DAY' as const },
};

describe('volumeRatio', () => {
  it('uses the rolling ratio by default and reports the other one', () => {
    expect(volumeRatio(snap())).toEqual({
      value: 0.71,
      basis: 'ROLLING_20',
      detail: '0.71x last 20 candles; 1.50x usual for 11:40 (10 sessions)',
    });
  });

  it('uses the time-of-day ratio when switched on', () => {
    expect(volumeRatio(snap(), timeOfDay)).toEqual({
      value: 1.5,
      basis: 'TIME_OF_DAY',
      detail: '1.50x usual for 11:40 (10 sessions); 0.71x last 20 candles',
    });
  });

  it('falls back to rolling when the slot has too few sessions', () => {
    const reading = volumeRatio(snap({ volTodSessions: 3 }), timeOfDay);
    expect(reading.value).toBe(0.71);
    expect(reading.basis).toBe('ROLLING_20');
    expect(reading.detail).toBe(
      '0.71x last 20 candles (fallback: usual for 11:40 n/a (3 sessions))',
    );
  });

  it('handles snapshots without a baseline (older data)', () => {
    const reading = volumeRatio(
      {
        ts: new Date('2026-12-22T11:45:00+05:30'),
        timeframe: '5m',
        volRatio: 0.71,
      },
      timeOfDay,
    );
    expect(reading).toMatchObject({ value: 0.71, basis: 'ROLLING_20' });
  });
});
