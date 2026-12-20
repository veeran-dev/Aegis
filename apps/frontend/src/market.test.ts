import { describe, expect, it } from 'vitest';
import { streamSchema, type Tick } from './api';
import { applyEvents, emptyMarket, MAX_TICKS } from './market';
import { price, time } from './format';

const tick = (instrument: string, lastPrice: number): Tick => ({
  type: 'tick', instrument, lastPrice, receivedAt: '2026-12-19T04:30:00Z',
  exchangeTimestamp: null, quote: null, depth: null,
});

describe('market stream projection', () => {
  it('accepts missing exchange data but rejects invalid stream messages', () => {
    expect(streamSchema.safeParse(tick('NSE:TCS', 100)).success).toBe(true);
    expect(streamSchema.safeParse({ type: 'tick', instrument: 'NSE:TCS', lastPrice: '100' }).success).toBe(false);
  });

  it('keeps the most recent quote for each instrument and processes status separately', () => {
    const state = applyEvents(emptyMarket, [
      tick('NSE:TCS', 100), tick('NSE:SBIN', 200), tick('NSE:TCS', 101),
      { type: 'freshness', instrument: 'NSE:TCS', state: 'stale' },
      { type: 'status', status: 'disconnected' },
    ]);
    expect(state.quotes['NSE:TCS'].lastPrice).toBe(101);
    expect(state.quotes['NSE:SBIN'].lastPrice).toBe(200);
    expect(state.freshness['NSE:TCS']).toBe('stale');
    expect(state.feedStatus).toBe('disconnected');
  });

  it('bounds recent ticks without losing the latest quote', () => {
    const state = applyEvents(emptyMarket, Array.from({ length: MAX_TICKS + 3 }, (_, i) => tick('NSE:TCS', i)));
    expect(state.recent).toHaveLength(MAX_TICKS);
    expect(state.recent[0].lastPrice).toBe(3);
    expect(state.quotes['NSE:TCS'].lastPrice).toBe(MAX_TICKS + 2);
  });
});

describe('display formatting', () => {
  it('does not fabricate missing prices or timestamps', () => {
    expect(price(null)).toBe('—');
    expect(time(null)).toBe('Unknown');
    expect(time('not a date')).toBe('Unknown');
  });

  it('displays exchange times in IST', () => {
    expect(time('2026-12-19T04:30:00Z')).toBe('10:00:00');
  });
});
