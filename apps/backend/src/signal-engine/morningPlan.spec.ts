import {
  exampleOneInput,
  istAt,
  levels,
  snapshot5m,
} from '../../test/factories/signals';
import { rules, type RulesConfig } from '../config/rules';
import { hasFixedExits } from '../shared/exitPlan';
import type { IndicatorSnapshot } from '../types/indicators';
import type { PlanRank } from '../types/plan';
import {
  evaluateMorningPlan,
  limitPlanned,
  openingRange,
  planStock,
  type MorningPlanInput,
} from './morningPlan';

const p = rules.morningPlan;
const TICK = 0.05;
/** Usual daily move 20 on a price of 500: stop 5, target 10. */
const plannedLevels = levels({ pdh: 505, pdl: 490, pdc: 500, atrDaily: 20 });

const at = (i: number) => new Date(istAt('09:20:00').getTime() + i * 300_000);
/** Candles from 09:15 with these closes; each opens at the close before. */
const candles = (
  closes: number[],
  last: Partial<IndicatorSnapshot> = {},
): IndicatorSnapshot[] =>
  closes.map((close, i) => {
    const open = closes[i - 1] ?? close;
    return snapshot5m('09:20', {
      ts: at(i),
      open,
      close,
      high: Math.max(open, close) + 0.5,
      low: Math.min(open, close) - 0.5,
      volRatio: 1,
      volRatioTod: 2,
      volTodSessions: 10,
      ...(i === closes.length - 1 ? last : {}),
    });
  });

/** A buy: 505 breaks at 09:45 with the Nifty up. */
const buy = (
  overrides: Partial<MorningPlanInput> = {},
  closes = [500, 501, 502, 503, 504, 506],
  last: Partial<IndicatorSnapshot> = {},
): MorningPlanInput => {
  const window = candles(closes, last);
  return {
    ...exampleOneInput(),
    window,
    snapshot: window[window.length - 1],
    levels: plannedLevels,
    indexWindow: window.map((c, i) =>
      snapshot5m('09:20', { ts: c.ts, open: 24_050 + i, close: 24_060 + i }),
    ),
    indexPreviousClose: 24_000,
    taken: false,
    ...overrides,
  };
};
const reason = (input: MorningPlanInput, config: RulesConfig = rules) =>
  evaluateMorningPlan(input, config).evaluation.reason;

describe('planStock', () => {
  it('has a level, stop and target for both sides before the open', () => {
    expect(planStock(plannedLevels, undefined, TICK)).toEqual({
      symbol: 'NSE:TCS',
      sides: [
        {
          side: 'BUY',
          level: 505,
          source: "yesterday's high",
          stop: 500,
          target: 515,
        },
        {
          side: 'SELL',
          level: 490,
          source: "yesterday's low",
          stop: 495,
          target: 480,
        },
      ],
    });
  });

  it('moves a level already passed in the first 15 minutes to their edge', () => {
    const { sides } = planStock(plannedLevels, { high: 508, low: 495 }, TICK);
    expect(sides[0]).toMatchObject({
      level: 508,
      source: "first 15 minutes' high",
      stop: 503,
      target: 518,
    });
    expect(sides[1]).toMatchObject({ level: 490, source: "yesterday's low" });
  });

  it('never plans a stop closer than the charges allow', () => {
    // A quarter of 14 is 3.5 (0.7%); the charges need about 3.7.
    const { sides } = planStock(
      { ...plannedLevels, atrDaily: 14 },
      undefined,
      TICK,
    );
    expect(sides[0].level - sides[0].stop).toBeGreaterThan(3.6);
  });

  it('plans nothing for a stock too quiet or too wild', () => {
    const plan = (atrDaily: number) =>
      planStock({ ...plannedLevels, atrDaily }, undefined, TICK);
    expect(plan(10).reason).toContain('usual daily move 2.00% is too small');
    expect(plan(10).sides).toEqual([]);
    expect(plan(30).reason).toBeUndefined(); // stop exactly 1.5%
    expect(plan(30.1).reason).toContain('is wider than 1.5%');
    expect(plan(Number.NaN).sides).toEqual([]);
  });
});

describe('openingRange', () => {
  it('needs all three candles and ignores later ones', () => {
    const c = candles([500, 503, 501, 520]);
    expect(openingRange(c)).toEqual({ high: 503.5, low: 499.5 });
    expect(openingRange(c.slice(0, 2))).toBeUndefined();
    expect(openingRange(c.slice(1))).toBeUndefined();
  });
});

describe('evaluateMorningPlan', () => {
  it('buys a confirmed break, with the planned distances and one target', () => {
    const { evaluation, signal, score } = evaluateMorningPlan(buy());
    expect(evaluation.outcome).toBe('SIGNAL');
    expect(signal).toMatchObject({
      side: 'BUY',
      setup: 'MORNING_PLAN',
      entryType: 'LIMIT',
      entry: 506.25,
      stopLoss: 501.25,
      riskPerShare: 5,
      t1: 516.25,
      t2: 516.25,
      sizeMultiplier: 1,
      validUntil: istAt('09:50:00'),
    });
    expect(signal && hasFixedExits(signal)).toBe(true);
    expect(score).toBe(2);
  });

  it('sells below yesterday low when the Nifty is down', () => {
    const input = buy({}, [500, 498, 496, 493, 491, 489]);
    const { signal } = evaluateMorningPlan({
      ...input,
      indexWindow: input.window.map((c, i) =>
        snapshot5m('09:20', { ts: c.ts, open: 23_950, close: 23_940 - i }),
      ),
    });
    expect(signal).toMatchObject({
      side: 'SELL',
      stopLoss: 493.75,
      t2: 478.75,
    });
  });

  it('never enters in the first 15 minutes, whatever the price does', () => {
    expect(reason(buy({}, [500, 501, 520]))).toBe(
      'plan: opening range forming',
    );
    // 09:35 is the first candle that may trigger.
    expect(
      evaluateMorningPlan(buy({}, [500, 501, 502, 506])).signal,
    ).toBeDefined();
  });

  it('needs a fresh break: staying beyond the level is not one', () => {
    expect(reason(buy({}, [500, 501, 502, 506, 506.5]))).toBe(
      'plan: no planned level broken',
    );
    expect(reason(buy({}, [500, 501, 502, 503, 505]))).toBe(
      'plan: no planned level broken',
    );
  });

  it.each<[string, MorningPlanInput]>([
    ['MP_CANDLE', buy({}, undefined, { open: 506.5 })],
    ['MP_VOLUME', buy({}, undefined, { volRatioTod: 1.49 })],
    ['MP_NIFTY', buy({ indexPreviousClose: 24_100 })],
    ['MP_NIFTY', buy({ indexWindow: [] })],
    ['MP_CHASE', buy({}, [500, 501, 502, 503, 504, 507.55])],
    ['MP_NEWS', buy({ newsScore: -0.3 })],
  ])('refuses a break without %s', (id, input) => {
    expect(reason(input)).toBe(`plan: break not confirmed: ${id}`);
  });

  it('passes at the limits: volume 1.5x and half a stop past the level', () => {
    const edge = buy({}, [500, 501, 502, 503, 504, 507.5], {
      volRatioTod: 1.5,
    });
    expect(evaluateMorningPlan(edge).signal).toBeDefined();
  });

  it('stops at 13:00, after one trade, and without the data it needs', () => {
    const flat = Array.from({ length: 44 }, () => 504);
    expect(
      evaluateMorningPlan(buy({}, [...flat, 506])).signal?.createdAt,
    ).toBeDefined(); // 13:00
    expect(reason(buy({}, [...flat, 504, 506]))).toBe(
      'plan: no entries after 13:00',
    );
    expect(reason(buy({ taken: true }))).toContain('already traded today');
    expect(reason(buy({ levels: undefined }))).toBe('levels missing');
    expect(reason(buy({ regime: undefined }))).toContain('regime unavailable');
    const gap = buy();
    expect(
      reason({ ...gap, window: gap.window.filter((_, i) => i !== 3) }),
    ).toBe('plan: candles missing since the open');
    expect(reason(buy({ gates: { ...buy().gates, killSwitch: true } }))).toBe(
      'gates failed: G1',
    );
  });
});

describe('with a place on the list (planRank)', () => {
  const rank = (overrides: Partial<PlanRank> = {}): PlanRank => ({
    place: 2,
    verdict: 'PICK',
    price: 500,
    movePct: 2,
    quantity: 66,
    profit: 500,
    sizeMultiplier: 0.5,
    ...overrides,
  });
  const reserve = rank({ place: 4, verdict: 'RESERVE' });
  /** A break on the candle that closes `count` candles after the open. */
  const breakAt = (count: number, place: PlanRank) =>
    buy({ rank: place }, [
      ...Array.from({ length: count - 1 }, () => 504),
      506,
    ]);

  it('trades a pick with its share of the budget, best place first', () => {
    const { signal, score } = evaluateMorningPlan(buy({ rank: rank() }));
    expect(signal?.sizeMultiplier).toBe(0.5);
    const first = evaluateMorningPlan(buy({ rank: rank({ place: 1 }) }));
    expect(first.score).toBeGreaterThan(score ?? Number.NaN);
  });

  it('lets a reserve trade from 11:00, not a candle earlier', () => {
    expect(reason(breakAt(20, reserve))).toBe(
      'plan: break not confirmed: MP_RESERVE',
    ); // 10:55
    expect(evaluateMorningPlan(breakAt(21, reserve)).signal).toBeDefined();
  });

  it('never trades a rejected stock', () => {
    expect(reason(breakAt(21, rank({ verdict: 'REJECTED' })))).toBe(
      'plan: planned profit does not pay for the trade',
    );
  });
});

describe('limitPlanned', () => {
  const signals = [1.6, 3, 2].map((volRatioTod, i) =>
    evaluateMorningPlan(
      buy({ symbol: `NSE:S${i}` }, undefined, { volRatioTod }),
    ),
  );
  const taken = (free: number) =>
    limitPlanned(signals, free)
      .filter((r) => r.signal)
      .map((r) => r.evaluation.symbol);

  it('keeps the strongest volume when several break in one candle', () => {
    expect(taken(3)).toHaveLength(3);
    expect(taken(1)).toEqual(['NSE:S1']);
    expect(taken(0)).toEqual([]);
    expect(taken(-1)).toEqual([]);
    expect(limitPlanned(signals, 1)[0].evaluation).toMatchObject({
      outcome: 'SKIPPED',
      reason: 'plan: trade limit reached: MP_LIMIT',
    });
  });

  it('is off by default', () => {
    expect(p.enabled).toBe(false);
  });
});
