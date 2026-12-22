import type { AnyEnvelope } from '../bus/envelope';
import { riskSignal } from '../../test/factories/risk';
import { candle5m } from '../../test/factories/candle';
import type { RuleEvaluation, RuleResult } from '../types/signal';
import { funnelBreak, SimObserver } from './observer';

const ts = new Date('2026-12-17T10:05:00.000+05:30');
const r = (id: string, passed: boolean, required = true): RuleResult => ({
  id,
  passed,
  required,
  detail: `${id} detail`,
});

function envelope(type: string, payload: unknown): AnyEnvelope {
  return {
    id: 'e',
    type,
    ts: ts.toISOString(),
    source: 'signal-engine',
    mode: 'replay',
    payload,
  } as unknown as AnyEnvelope;
}

function evaluation(overrides: Partial<RuleEvaluation>): RuleEvaluation {
  return {
    symbol: 'NSE:TCS',
    ts,
    layer: 3,
    regime: 'TREND_UP',
    bias: 'LONG',
    setupTried: [],
    results: [],
    outcome: 'SKIPPED',
    reason: 'no setup fired',
    ...overrides,
  };
}

describe('SimObserver', () => {
  it('counts the funnel by layer reached', () => {
    const o = new SimObserver(new Set(['NSE:TCS']), 10);
    o.observe(envelope('candle.closed', candle5m('10:00')));
    o.observe(
      envelope('candle.closed', {
        ...candle5m('10:00'),
        symbol: 'NSE:NIFTY 50',
      }),
    );
    o.observe(
      envelope(
        'rule.evaluated',
        evaluation({ layer: 0, reason: 'gates failed: G4' }),
      ),
    );
    o.observe(
      envelope('rule.evaluated', evaluation({ layer: 2, reason: 'bias NONE' })),
    );
    o.observe(envelope('rule.evaluated', evaluation({ layer: 3 })));
    o.observe(
      envelope(
        'rule.evaluated',
        evaluation({ layer: 4, reason: 'filters failed: F3' }),
      ),
    );
    o.observe(
      envelope(
        'rule.evaluated',
        evaluation({ layer: 6, outcome: 'SIGNAL', reason: undefined }),
      ),
    );
    const { funnel, skipReasons } = o.report();
    expect(funnel).toMatchObject({
      candles5m: 1,
      evaluated: 5,
      passedGates: 4,
      regimeOk: 4,
      biasOk: 3,
      setupFired: 2,
      filtersOk: 1,
    });
    expect(skipReasons).toEqual({
      'L0 gates failed: G4': 1,
      'L2 bias NONE': 1,
      'L3 no setup fired': 1,
      'L4 filters failed: F3': 1,
    });
    expect(funnelBreak(funnel)).toBe('signals');
  });

  it('reports a near miss only when exactly one required rule failed', () => {
    const o = new SimObserver(new Set(['NSE:TCS']), 10);
    o.observe(
      envelope(
        'rule.evaluated',
        evaluation({
          results: [
            r('G1', true),
            r('BIAS', true),
            // Breakout misses by one rule: a near miss.
            r('B_WINDOW', true),
            r('B1', true),
            r('B5', false),
            r('B7', true),
            // Pullback misses by two: a blocker, not a near miss.
            r('C_WINDOW', true),
            r('C3', false),
            r('C6', false),
            // ORB is outside its window: neither.
            r('A_WINDOW', false),
            r('A4', false),
            // Optional rules never count.
            r('G5', false, false),
          ],
        }),
      ),
    );
    const report = o.report();
    expect(report.nearMisses).toEqual([
      {
        time: '10:05',
        symbol: 'NSE:TCS',
        stage: 'LEVEL_BREAKOUT',
        ruleId: 'B5',
        detail: 'B5 detail',
      },
    ]);
    expect(report.blockers).toEqual({
      LEVEL_BREAKOUT: { B5: 1 },
      VWAP_PULLBACK: { C3: 1, C6: 1 },
    });
  });

  it('is not a near miss when the setup stopped before its last rule', () => {
    const o = new SimObserver(new Set(['NSE:TCS']), 10);
    o.observe(
      envelope(
        'rule.evaluated',
        evaluation({
          results: [
            // ORB stopped at the day-type gate: A1-A6 never ran.
            r('A_WINDOW', true),
            r('A_DAYTYPE', false),
            r('A_GAP', true),
            // Pullback stopped at C3: C4-C7 never ran.
            r('C_WINDOW', true),
            r('C1', true),
            r('C3', false),
          ],
        }),
      ),
    );
    const report = o.report();
    expect(report.nearMisses).toEqual([]);
    // Still counted as what blocked the setup.
    expect(report.blockers).toEqual({
      ORB: { A_DAYTYPE: 1 },
      VWAP_PULLBACK: { C3: 1 },
    });
  });

  it('caps the near-miss list', () => {
    const o = new SimObserver(new Set(['NSE:TCS']), 1);
    for (let i = 0; i < 3; i += 1) {
      o.observe(
        envelope(
          'rule.evaluated',
          evaluation({ results: [r('C6', false), r('C7', true)] }),
        ),
      );
    }
    expect(o.report().nearMisses).toHaveLength(1);
    expect(o.report().blockers.VWAP_PULLBACK.C6).toBe(3);
  });

  it('tracks signals, risk, orders and positions', () => {
    const o = new SimObserver(new Set(['NSE:TCS']), 10);
    const signal = riskSignal();
    o.observe(envelope('signal.created', signal));
    o.observe(
      envelope('risk.approved', {
        signal,
        decision: {
          signalId: signal.id,
          approved: true,
          quantity: 5,
          checks: [],
          decidedAt: ts,
        },
      }),
    );
    const order = {
      id: 'o1',
      signalId: signal.id,
      symbol: 'NSE:TCS',
      side: 'BUY',
      kind: 'ENTRY',
      orderType: 'SL',
      quantity: 5,
      status: 'OPEN',
      filledQty: 0,
      createdAt: ts,
      updatedAt: ts,
    };
    o.observe(envelope('order.updated', order));
    o.observe(
      envelope('order.updated', { ...order, status: 'COMPLETE', filledQty: 5 }),
    );
    const position = {
      id: 'p1',
      signalId: signal.id,
      symbol: 'NSE:TCS',
      side: 'BUY',
      state: 'OPEN_FULL',
      quantity: 5,
      entryPrice: 100,
      stopLoss: 99,
      t1: 101,
      t2: 102,
      realizedPnl: 0,
      openedAt: ts,
    };
    o.observe(envelope('position.opened', position));
    o.observe(
      envelope('position.closed', {
        ...position,
        state: 'CLOSED',
        realizedPnl: 12.5,
      }),
    );
    const report = o.report();
    expect(report.funnel).toMatchObject({
      signals: 1,
      riskApproved: 1,
      entryOrders: 1,
      filled: 1,
      closed: 1,
    });
    expect(report.orders).toHaveLength(1);
    expect(report.orders[0].status).toBe('COMPLETE');
    expect(report.riskDecisions[0].symbol).toBe('NSE:TCS');
    expect(report.realizedPnl).toBe(12.5);
    expect(funnelBreak(report.funnel)).toBeUndefined();
  });
});
