import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { StockTimeline } from './api';
import { DecisionPanel } from './DecisionPanel';

const ist = (hhmm: string) => new Date(`2026-12-22T${hhmm}:00+05:30`).toISOString();

const timeline: StockTimeline = {
  symbol: 'NSE:TMCV',
  date: '2026-12-22',
  funnel: { evaluated: 74, passedGates: 63, regimeOk: 63, biasOk: 60, setupFired: 1, signals: 0, approved: 0, filled: 0, closed: 0 },
  stoppedAt: 'Signal',
  events: [
    { id: 'a', kind: 'checks', at: ist('10:35'), until: ist('14:10'), count: 44, candle: ist('10:30'), title: 'No setup: VWAP pullback – pullback never formed', details: ['VWAP pullback: Pullback never formed (pullback has 0 candles, need 2)'], tone: 'neutral' },
    { id: 'b', kind: 'near_miss', at: ist('09:45'), candle: ist('09:40'), title: 'Near miss: Opening range breakout – breakout volume too low', details: ['Breakout volume too low (volume ratio 0.77 >= 1.5)'], tone: 'warn', marker: 'near_miss' },
  ],
  overlays: { positions: [] },
};

const render = (props: Partial<Parameters<typeof DecisionPanel>[0]> = {}) =>
  renderToStaticMarkup(createElement(DecisionPanel, {
    symbol: 'NSE:TMCV', date: '2026-12-22', onDateChange: () => undefined,
    state: { timeline, error: false, loading: false }, selectedId: null, onSelect: () => undefined, ...props,
  }));

describe('DecisionPanel', () => {
  it('shows where the stock stopped, the funnel and the merged rows', () => {
    const html = render();
    expect(html).toContain('Stopped at: Signal');
    expect(html).toContain('<li class="stopped"><span>Signal</span><strong>0</strong></li>');
    expect(html).toContain('10:35–14:10');
    expect(html).toContain(' ×44');
    // A merged check shows its values only when selected; a near miss always does.
    expect(html).not.toContain('pullback has 0 candles');
    expect(html).toContain('volume ratio 0.77 &gt;= 1.5');
    expect(render({ selectedId: 'a' })).toContain('pullback has 0 candles');
  });

  it('explains an empty day and the index', () => {
    const empty = { ...timeline, events: [], funnel: { ...timeline.funnel, evaluated: 0 }, stoppedAt: undefined };
    expect(render({ state: { timeline: empty, error: false, loading: false } })).toContain('Nothing recorded for TMCV on 2026-12-22');
    expect(render({ symbol: 'NSE:NIFTY 50', state: { timeline: empty, error: false, loading: false } })).toContain('it is not traded');
  });

  it('reports a failed load', () => {
    expect(render({ state: { error: true, loading: false } })).toContain('Decision timeline unavailable');
  });
});
