import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PickTrade } from './api';
import { PickTradesTable } from './PickTradesPanel';

const show = (enabled: boolean, trades: PickTrade[]) =>
  renderToStaticMarkup(createElement(PickTradesTable, { data: { enabled, trades } }));
const trade: PickTrade = {
  tradeDate: '2026-12-30', symbol: 'INOXWIND', kind: 'INTRADAY', side: 'SELL', status: 'WAITING', plannedQuantity: 618,
};

describe('chosen picks on Market Desk', () => {
  it('says how to switch it on', () => {
    expect(show(false, [])).toContain('PICKS_TRADING=on');
  });

  it('shows an open trade and why another one waits', () => {
    const markup = show(true, [
      { ...trade, status: 'OPEN', quantity: 618, entryPrice: 53.9, stopPrice: 54.7, targetPrice: 51.88, lastPrice: 53, netPnl: 512.5 },
      { ...trade, symbol: 'VMM', note: 'SPREAD_CHECK: too wide' },
    ]);
    expect(markup).toContain('Short, intraday');
    expect(markup).toContain('class="positive">₹512.50');
    expect(markup).toContain('Waiting to enter');
    expect(markup).toContain('SPREAD_CHECK: too wide');
  });

  it('shows news, and what the news rule would have done', () => {
    const news = [{ id: 'a', at: '2026-12-30T05:00:00Z', impact: 'HIGH', sentiment: 0.8, summary: 'Large order won', against: true }];
    const rule = { at: '2026-12-30T05:02:00Z', price: 54.1, netPnl: -160 };
    const open = { ...trade, status: 'OPEN' as const, news, newsRule: rule };
    const markup = show(true, [open]);
    expect(markup).toContain('30 Dec, 10:30, high impact, good for the company, against this trade: Large order won');
    expect(markup).toContain('would have closed at ₹54.10');
    expect(show(true, [{ ...open, newsRule: { at: rule.at } }])).toContain('would not have entered');
    const closed = show(true, [{ ...open, status: 'CLOSED', exitReason: 'NEWS' }]);
    expect(closed).toContain('Closed on news');
    expect(closed).not.toContain('would have');
  });

  it('says whether news is read and acted on', () => {
    const line = (over: object) => renderToStaticMarkup(createElement(PickTradesTable, { data: { enabled: true, trades: [trade], ...over } }));
    expect(line({})).toContain('News is not read');
    expect(line({ newsRead: true })).toContain('PICKS_NEWS_EXIT');
    expect(line({ newsRead: true, newsExit: true })).toContain('closes it');
    expect(line({ newsRead: true, newsProblem: 'Filings missing' })).toContain('Filings missing');
  });

  it('names how a trade ended', () => {
    expect(show(true, [{ ...trade, status: 'CLOSED', exitReason: 'STOP', netPnl: -586 }])).toContain('Stopped out');
  });
});
