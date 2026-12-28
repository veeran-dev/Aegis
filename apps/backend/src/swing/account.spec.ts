import { swingConfig } from '../config/swing';
import { swingRiskConfig } from '../config/swingRisk';
import { advance, openAccount, planMonth, type SessionInput } from './account';
import { deliveryCharges } from './charges';
import { parsePurpose } from './corporateActions';
import type { AccountState, Plan, Ranking, SwingBar } from './types';

const bar = (symbol: string, open: number, more: Partial<SwingBar> = {}) => ({
  symbol,
  open,
  high: Math.max(open, more.close ?? 0) * 1.01,
  low: Math.min(open, more.close ?? open) * 0.99,
  close: open,
  turnover: 1e8,
  ...more,
});
const day = (
  date: string,
  bars: SwingBar[],
  more: Partial<SessionInput> = {},
): SessionInput => ({
  date,
  bars: new Map(bars.map((b) => [b.symbol, b])),
  actions: [],
  renames: [],
  ...more,
});
const withPlan = (state: AccountState, plan: Partial<Plan>): AccountState => ({
  ...state,
  plan: { signalDate: state.date, sells: [], buys: [], ...plan },
});
const start = openAccount('2026-12-31', 200_000);
/** An account that bought ABC at 100 on 1 January. */
const holding = () =>
  advance(
    withPlan(start, { buys: ['ABC'] }),
    day('2027-01-01', [bar('ABC', 100)]),
  ).state;

describe('delivery charges', () => {
  it('matches Zerodha on ₹20,000 (0.1% tax both sides, DP on the sale)', () => {
    // 20 tax + 3 stamp + (0.614 exchange + 0.02 SEBI) with 18% GST
    expect(deliveryCharges('BUY', 20_000)).toBe(23.75);
    expect(deliveryCharges('SELL', 20_000)).toBe(36.09);
  });
});

describe('swing paper account', () => {
  it('buys a tenth of the account at the open, with slippage and a stop', () => {
    const [h] = holding().holdings;
    expect(h).toMatchObject({ symbol: 'ABC', entryPrice: 100.1, stop: 80.08 });
    expect(h.quantity).toBe(199);
    expect(h.quantity * h.entryPrice + h.buyCharges).toBeLessThanOrEqual(
      20_000,
    );
  });

  it('never spends more than it has', () => {
    const names = Array.from({ length: 12 }, (_, i) => `S${i}`);
    const { state, notes } = advance(
      withPlan(start, { buys: names }),
      day(
        '2027-01-01',
        names.map((n) => bar(n, 333)),
      ),
    );
    expect(state.cash).toBeGreaterThanOrEqual(0);
    expect(state.holdings).toHaveLength(swingRiskConfig.maxOpenPositions);
    expect(notes).toHaveLength(2);
  });

  it('does not buy a share locked at one price', () => {
    const { state, notes } = advance(
      withPlan(start, { buys: ['ABC'] }),
      day('2027-01-01', [bar('ABC', 100, { high: 100, low: 100 })]),
    );
    expect(state.holdings).toHaveLength(0);
    expect(notes[0]).toContain('no normal trading');
  });

  it('keeps holdings overnight: nothing is sold without a reason', () => {
    let state = holding();
    for (const date of ['2027-01-04', '2027-01-05', '2027-01-06']) {
      const result = advance(state, day(date, [bar('ABC', 105)]));
      expect(result.closed).toHaveLength(0);
      state = result.state;
    }
    expect(state.holdings).toHaveLength(1);
  });

  it('sells at the stop, or at the open when it gaps below', () => {
    const touched = advance(
      holding(),
      day('2027-01-04', [bar('ABC', 95, { low: 79, close: 90 })]),
    );
    expect(touched.closed[0]).toMatchObject({ reason: 'STOP', exitPrice: 80 });
    const gap = advance(holding(), day('2027-01-04', [bar('ABC', 70)]));
    expect(gap.closed[0]).toMatchObject({ reason: 'STOP', exitPrice: 69.93 });
  });

  it('just above the stop nothing happens', () => {
    const { closed } = advance(
      holding(),
      day('2027-01-04', [bar('ABC', 95, { low: 80.09 })]),
    );
    expect(closed).toHaveLength(0);
  });

  it('waits when a share is locked at its limit, then sells at the next open', () => {
    const lock = { high: 75, low: 75 };
    const first = advance(holding(), day('2027-01-04', [bar('ABC', 75, lock)]));
    expect(first.closed).toHaveLength(0);
    const next = advance(first.state, day('2027-01-05', [bar('ABC', 71)]));
    expect(next.closed[0]).toMatchObject({ reason: 'STOP', exitPrice: 70.93 });
  });

  it('money adds up after a sale', () => {
    const { state, closed } = advance(
      withPlan(holding(), { sells: [{ symbol: 'ABC', reason: 'RANK' }] }),
      day('2027-02-01', [bar('ABC', 120)]),
    );
    expect(state.holdings).toHaveLength(0);
    expect(state.cash - 200_000).toBeCloseTo(closed[0].netPnl, 2);
    expect(state.chargesPaid).toBeCloseTo(closed[0].charges, 2);
  });

  it.each([
    ['BONUS 1:1', 50],
    ['BONUS 1:2', 66.7],
    ['DEMERGER', 80],
  ])('%s is no loss and does not hit the stop', (purpose, open) => {
    const before = holding();
    const { state, closed } = advance(
      before,
      day('2027-01-04', [bar('ABC', open, { low: open })], {
        actions: [
          {
            symbol: 'ABC',
            exDate: '2027-01-04',
            purpose,
            ...parsePurpose(purpose)!,
          },
        ],
      }),
    );
    expect(closed).toHaveLength(0);
    expect(Math.abs(state.equity - before.equity)).toBeLessThan(20);
    const sold = advance(
      withPlan(state, { sells: [{ symbol: 'ABC', reason: 'RANK' }] }),
      day('2027-02-01', [bar('ABC', open)]),
    );
    expect(sold.state.cash - 200_000).toBeCloseTo(sold.closed[0].netPnl, 1);
  });

  it('follows a renamed share', () => {
    const { state } = advance(
      holding(),
      day('2027-01-04', [bar('XYZ', 110)], {
        renames: [{ from: 'ABC', to: 'XYZ', date: '2027-01-04' }],
      }),
    );
    expect(state.holdings[0]).toMatchObject({ symbol: 'XYZ', lastPrice: 110 });
  });

  it('warns about a share that stopped trading', () => {
    let state = holding();
    let notes: string[] = [];
    for (let d = 4; d < 9; d += 1) {
      ({ state, notes } = advance(state, day(`2027-01-0${d}`, [])));
    }
    expect(notes[0]).toContain('merger');
  });

  it('refuses to process a day twice', () => {
    expect(() => advance(start, day('2026-12-31', []))).toThrow('already');
  });
});

describe('month-end plan', () => {
  const ranking = (names: string[], strong = true): Ranking => ({
    date: '2027-01-29',
    market: { close: 1, average: 1, strong },
    ranked: names.map((symbol, i) => ({
      symbol,
      rank: i + 1,
      score: 100 - i,
      strength: 1,
      close: 100,
    })),
  });
  const names = Array.from({ length: 40 }, (_, i) => `S${i + 1}`);
  const swap = (at: number) => names.map((n, i) => (i === at - 1 ? 'ABC' : n));

  it('buys the ten strongest', () => {
    const plan = planMonth(start, ranking(names), new Set());
    expect(plan.buys).toEqual(names.slice(0, 10));
  });

  it('keeps a holding at rank 20 and sells it at rank 21', () => {
    const kept = planMonth(holding(), ranking(swap(20)), new Set());
    expect(kept.sells).toEqual([]);
    expect(kept.buys).toHaveLength(9);
    const sold = planMonth(holding(), ranking(swap(21)), new Set());
    expect(sold.sells).toEqual([{ symbol: 'ABC', reason: 'RANK' }]);
    expect(sold.buys).toHaveLength(10);
  });

  it('goes to cash in a weak market', () => {
    const plan = planMonth(holding(), ranking(swap(1), false), new Set());
    expect(plan.sells).toEqual([{ symbol: 'ABC', reason: 'WEAK_MARKET' }]);
    expect(plan.buys).toEqual([]);
  });

  it('never buys a share on the ASM or GSM list, but keeps one it holds', () => {
    const plan = planMonth(holding(), ranking(swap(1)), new Set(['ABC', 'S2']));
    expect(plan.sells).toEqual([]);
    expect(plan.buys).not.toContain('S2');
  });

  it('skips falling shares and shares too expensive for one place', () => {
    const r = ranking(['A', 'B', 'C']);
    r.ranked[0].close = 19_500;
    r.ranked[1].score = -0.1;
    expect(planMonth(start, r, new Set()).buys).toEqual(['C']);
  });

  it('stops buying after the fall limit, but still sells', () => {
    const before = { ...holding(), peak: 260_000 };
    const { state, notes } = advance(
      before,
      day('2027-01-04', [bar('ABC', 100)]),
    );
    expect(state.buyingPaused).toBe(true);
    expect(notes[0]).toContain('--resume');
    const plan = planMonth(state, ranking(names), new Set());
    expect(plan.buys).toEqual([]);
    expect(plan.sells).toHaveLength(1);
  });
});

describe('swing limits', () => {
  it('are frozen and agree with the rule', () => {
    expect(Object.isFrozen(swingRiskConfig)).toBe(true);
    expect(swingRiskConfig.maxOpenPositions).toBe(swingConfig.rule.holdings);
    expect(
      swingRiskConfig.maxPositionValuePct * swingRiskConfig.emergencyStopPct,
    ).toBeLessThanOrEqual(swingRiskConfig.riskPerTradePct + 1e-9);
  });
});
