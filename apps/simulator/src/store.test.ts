import { describe, expect, it } from 'vitest';
import { changedOverrides, filterLogs, initialView, MAX_LOG_LINES, reduce } from './store';
import type { LogLine } from './types';

const line = (seq: number, overrides: Partial<LogLine> = {}): LogLine => ({
  seq,
  level: 'info',
  msg: `line ${seq}`,
  fields: {},
  ...overrides,
});

describe('reduce', () => {
  it('appends new log lines and ignores ones already held', () => {
    let view = reduce(initialView, { type: 'logs', lines: [line(1), line(2)] });
    view = reduce(view, { type: 'logs', lines: [line(2), line(3)] });
    expect(view.logs.map((l) => l.seq)).toEqual([1, 2, 3]);
  });

  it('starts over when a new run restarts the sequence', () => {
    let view = reduce(initialView, { type: 'logs', lines: [line(1), line(2), line(3)] });
    view = reduce(view, { type: 'logs', lines: [line(1)] });
    expect(view.logs.map((l) => l.seq)).toEqual([1]);
  });

  it('caps the buffer', () => {
    const lines = Array.from({ length: MAX_LOG_LINES + 10 }, (_, i) => line(i + 1));
    const view = reduce(initialView, { type: 'logs', lines });
    expect(view.logs).toHaveLength(MAX_LOG_LINES);
    expect(view.logs[0].seq).toBe(11);
  });

  it('reset clears logs and report but keeps the state', () => {
    let view = reduce(initialView, { type: 'logs', lines: [line(1)] });
    view = reduce(view, { type: 'connected', connected: true });
    view = reduce(view, { type: 'reset' });
    expect(view.logs).toEqual([]);
    expect(view.connected).toBe(true);
  });
});

describe('filterLogs', () => {
  const lines = [
    line(1, { level: 'debug', msg: 'Stock evaluated', fields: { symbol: 'NSE:HAL', failed: ['C3: pullback'] } }),
    line(2, { level: 'info', msg: 'Risk rejected', fields: { symbol: 'NSE:TCS' } }),
    line(3, { level: 'warn', msg: 'Feed gap', fields: {} }),
  ];

  it('filters by level, symbol and text in message or fields', () => {
    const all = new Set(['debug', 'info', 'warn', 'error']);
    expect(filterLogs(lines, { levels: new Set(['info', 'warn']), text: '', symbol: '' }).map((l) => l.seq)).toEqual([2, 3]);
    expect(filterLogs(lines, { levels: all, text: '', symbol: 'NSE:HAL' }).map((l) => l.seq)).toEqual([1]);
    expect(filterLogs(lines, { levels: all, text: 'c3', symbol: '' }).map((l) => l.seq)).toEqual([1]);
    expect(filterLogs(lines, { levels: all, text: 'risk', symbol: '' }).map((l) => l.seq)).toEqual([2]);
  });
});

describe('changedOverrides', () => {
  const live = [
    { key: 'breakout.minVolRatio', value: 1.8 },
    { key: 'pullback.triggerVolRatio', value: 1.2 },
    { key: 'orb.maxGapPct', value: 2 },
  ];

  it('keeps only valid values that differ from live', () => {
    expect(
      changedOverrides(live, { 'breakout.minVolRatio': '1.2', 'pullback.triggerVolRatio': '1.2', 'orb.maxGapPct': '' }),
    ).toEqual({ overrides: { 'breakout.minVolRatio': 1.2 }, invalid: [] });
  });

  it('flags negative or non-numeric input; 0 is valid', () => {
    expect(changedOverrides(live, { 'breakout.minVolRatio': '-1', 'orb.maxGapPct': 'abc', 'pullback.triggerVolRatio': '0' })).toEqual({
      overrides: { 'pullback.triggerVolRatio': 0 },
      invalid: ['breakout.minVolRatio', 'orb.maxGapPct'],
    });
  });
});
