import { describe, expect, it } from 'vitest';
import { configFile, configName, daysBetween, periodOf, readDraft, runningTotal, stocksOf } from './setups';
import type { DayOption, SettingGroup } from './types';

const setting = (key: string, value: number, min: number, max: number, whole = false) => ({
  key,
  value,
  min,
  max,
  whole,
  label: key,
  help: '',
});
const groups: SettingGroup[] = [
  { id: 'a', title: 'A', settings: [setting('targets.t2R', 2, 0.1, 20), setting('manage.trailCandles', 2, 1, 30, true)] },
];
const day = (date: string, ...symbols: string[]): DayOption => ({
  date,
  instruments: symbols.map((symbol) => ({ symbol, ticks: 1 })),
});

describe('readDraft', () => {
  it('keeps changed values and ignores empty or unchanged ones', () => {
    expect(readDraft(groups, { 'targets.t2R': ' 3 ', 'manage.trailCandles': '2' })).toEqual({
      overrides: { 'targets.t2R': 3 },
      problems: {},
    });
    expect(readDraft(groups, { 'targets.t2R': '' }).overrides).toEqual({});
  });

  it('accepts the limits and explains what is wrong past them', () => {
    expect(readDraft(groups, { 'targets.t2R': '20' }).problems).toEqual({});
    expect(readDraft(groups, { 'targets.t2R': '20.1', 'manage.trailCandles': '2.5' })).toEqual({
      overrides: {},
      problems: { 'targets.t2R': 'Use a number from 0.1 to 20', 'manage.trailCandles': 'Use a whole number' },
    });
    expect(readDraft(groups, { 'targets.t2R': 'abc' }).problems['targets.t2R']).toBeDefined();
  });
});

describe('days and stocks', () => {
  const days = [day('2026-12-23', 'NSE:NIFTY 50', 'NSE:TCS'), day('2026-12-22', 'NSE:INFY'), day('2026-12-21', 'NSE:HAL')];

  it('selects a range in either direction, oldest first', () => {
    expect(daysBetween(days, '2026-12-22', '2026-12-23').map((d) => d.date)).toEqual(['2026-12-22', '2026-12-23']);
    expect(daysBetween(days, '2026-12-23', '2026-12-22')).toHaveLength(2);
  });

  it('lists stocks without the index, and names the period', () => {
    expect(stocksOf(days)).toEqual(['NSE:HAL', 'NSE:INFY', 'NSE:TCS']);
    expect(periodOf(['2026-12-22'])).toBe('2026-12-22');
    expect(periodOf(['2026-12-22', '2026-12-23'])).toBe('2026-12-22 to 2026-12-23 (2 days)');
  });
});

it('runningTotal adds up the days', () => {
  expect(
    runningTotal([
      { date: 'a', netPnl: 0.1 },
      { date: 'b', netPnl: 0.2 },
      { date: 'c', netPnl: -1 },
    ]).map((p) => p.total),
  ).toEqual([0.1, 0.3, -0.7]);
});

it('configFile writes a name configs/*.json accepts', () => {
  expect(configName('  Practice, closer target! ')).toBe('practice-closer-target');
  expect(configName('தமிழ்')).toBe('my-setup');
  expect(JSON.parse(configFile({ name: 'A b', experiments: ['practice'], overrides: { 'targets.t2R': 3 } }))).toEqual({
    name: 'a-b',
    description: 'Saved from the simulator screen.',
    experiments: ['practice'],
    overrides: { 'targets.t2R': 3 },
  });
});
