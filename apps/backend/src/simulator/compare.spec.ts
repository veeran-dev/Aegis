import { computeCharges, ratesFor } from '../shared/charges';
import { riskSignal } from '../../test/factories/risk';
import type { Position } from '../types/order';
import { dayResult, formatTotals, totals, tradeResults } from './compare';
import type { SimReport } from './observer';

const DATE = '2026-12-22';

function position(overrides: Partial<Position>): Position {
  return {
    id: 'p1',
    signalId: 'sig-1',
    symbol: 'NSE:TMCV',
    side: 'SELL',
    state: 'CLOSED',
    quantity: 100,
    entryPrice: 400,
    stopLoss: 404,
    t1: 396,
    t2: 392,
    exitPrice: 392,
    exitReason: 'TARGET',
    realizedPnl: 600,
    openedAt: new Date(`${DATE}T09:40:00+05:30`),
    closedAt: new Date(`${DATE}T11:00:00+05:30`),
    ...overrides,
  };
}

function report(positions: Position[]): SimReport {
  return {
    signals: [
      riskSignal({
        id: 'sig-1',
        symbol: 'NSE:TMCV',
        side: 'SELL',
        setup: 'ORB',
        entry: 400,
        stopLoss: 404,
        riskPerShare: 4,
      }),
    ],
    riskDecisions: [{ approved: true }, { approved: false }],
    positions,
  } as unknown as SimReport;
}

describe('compare', () => {
  it('charges a short trade on the sell-first round trip and measures R on the initial risk', () => {
    const [trade] = tradeResults(DATE, report([position({})]));
    // Sold 100 at 400, bought back for 40,000 - 600 = 39,400.
    const charges = computeCharges(39_400, 40_000, ratesFor(DATE)).total;

    expect(trade).toMatchObject({
      symbol: 'NSE:TMCV',
      side: 'SELL',
      setup: 'ORB',
      grossPnl: 600,
      charges,
    });
    expect(trade.netPnl).toBeCloseTo(600 - charges, 2);
    // Risk = 4 per share x 100 = 400, even if the stop was trailed later.
    expect(trade.r).toBeCloseTo((600 - charges) / 400, 2);
  });

  it('charges a long trade on the buy-first round trip', () => {
    const [trade] = tradeResults(
      DATE,
      report([position({ side: 'BUY', realizedPnl: -400, stopLoss: 396 })]),
    );
    const charges = computeCharges(40_000, 39_600, ratesFor(DATE)).total;
    expect(trade.charges).toBe(charges);
    expect(trade.netPnl).toBeLessThan(-400);
  });

  it('counts only closed positions as trades, and cancelled entries as unfilled', () => {
    const day = dayResult(
      DATE,
      6,
      report([
        position({}),
        position({ id: 'p2', state: 'CANCELLED', realizedPnl: 0 }),
        position({ id: 'p3', state: 'OPEN_FULL', realizedPnl: 0 }),
      ]),
      undefined,
    );
    expect(day.trades).toHaveLength(1);
    expect(day.unfilled).toBe(1);
    expect(day.approved).toBe(1);
    expect(day.signals).toBe(1);
  });

  it('totals across days with wins and the worst drawdown', () => {
    const win = dayResult(DATE, 6, report([position({})]), undefined);
    const loss = dayResult(
      '2026-12-23',
      6,
      report([position({ realizedPnl: -800 })]),
      undefined,
    );
    const t = totals([win, loss]);

    expect(t.trades).toBe(2);
    expect(t.wins).toBe(1);
    expect(t.netPnl).toBeCloseTo(
      win.trades[0].netPnl + loss.trades[0].netPnl,
      2,
    );
    expect(t.maxDrawdown).toBeCloseTo(loss.trades[0].netPnl, 2);
    expect(formatTotals([{ label: 'baseline', totals: t }])).toContain(
      'baseline',
    );
  });

  it('no trades means zero totals, not NaN', () => {
    const t = totals([dayResult(DATE, 6, report([]), 'signals')]);
    expect(t).toMatchObject({
      trades: 0,
      netPnl: 0,
      totalR: 0,
      maxDrawdown: 0,
    });
    expect(formatTotals([{ label: 'baseline', totals: t }])).not.toContain(
      'NaN',
    );
  });
});
