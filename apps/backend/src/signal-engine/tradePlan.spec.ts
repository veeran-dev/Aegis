import {
  exampleOneInput,
  istAt,
  levels,
  mirrorInput,
  snapshot5m,
} from '../../test/factories/signals';
import { rules, type RulesConfig } from '../config/rules';
import { computeCharges, ratesFor } from '../shared/charges';
import { minimumMove } from '../shared/tradeCost';
import type { Signal } from '../types/signal';
import { evaluateStock } from './evaluate';
import { checkTradePlan, plannedProfit, roomAhead } from './tradePlan';

const on = (
  ...names: Array<'dayRank' | 'room' | 'plannedProfit' | 'costFilter'>
) =>
  names.reduce<RulesConfig>(
    (config, name) => ({
      ...config,
      [name]: { ...config[name], enabled: true },
    }),
    rules,
  );

const signal = (overrides: Partial<Signal> = {}): Signal => ({
  id: 'sig-1',
  symbol: 'NSE:TCS',
  side: 'BUY',
  setup: 'ORB',
  entryType: 'STOP',
  entry: 500,
  stopLoss: 495,
  riskPerShare: 5,
  t1: 505,
  t2: 510,
  sizeMultiplier: 1,
  validUntil: istAt('10:10:00'),
  newsScore: 0,
  regime: 'TREND_UP',
  rules: [],
  rulesVersion: 'v1',
  createdAt: istAt('10:00:01'),
  ...overrides,
});

const today = [snapshot5m('09:20', { high: 501, low: 498 })];
/** No level ahead, 20 points of usual move from the low of 498. */
const open = levels({ pdh: 490, pdl: 480, atrDaily: 20 });

const check = (
  s: Signal,
  config: RulesConfig,
  l = open,
  place?: { rank: number; of: number },
) =>
  checkTradePlan(
    {
      evaluation: {
        symbol: s.symbol,
        ts: istAt('10:00:00'),
        layer: 4,
        bias: 'LONG',
        setupTried: ['ORB'],
        results: [],
        outcome: 'SIGNAL',
      },
      signal: s,
      score: 1,
    },
    { levels: l, window: today },
    place,
    config,
  );

describe('roomAhead', () => {
  it('is what is left of the usual daily move when no level is ahead', () => {
    // 498 + 20 = 518
    expect(roomAhead(signal(), open, today)).toEqual({
      distance: 18,
      dailyMoveLeft: 18,
    });
  });

  it('stops at the nearest real level ahead, not at pivots', () => {
    const l = levels({
      pdh: 512,
      pdl: 480,
      r1: 503,
      swingHighs: [509, 530],
      swingLows: [470],
      atrDaily: 20,
    });
    expect(roomAhead(signal(), l, today)).toMatchObject({
      distance: 9,
      level: 509,
    });
  });

  it('ignores a level already reached (closer than 0.1%) but keeps one at 0.1%', () => {
    const at = (pdh: number) =>
      roomAhead(signal(), levels({ pdh, pdl: 480, atrDaily: 20 }), today);
    expect(at(500.4).level).toBeUndefined();
    expect(at(500.5).level).toBe(500.5);
  });

  it('is zero, never negative, when the usual move is used up', () => {
    const used = [snapshot5m('09:20', { high: 501, low: 470 })];
    expect(roomAhead(signal(), open, used).distance).toBe(0);
  });

  it('mirrors for a sell', () => {
    const l = levels({ pdh: 520, pdl: 510, swingLows: [488], atrDaily: 20 });
    // From the high of 501 the usual move ends at 481.
    expect(
      roomAhead(signal({ side: 'SELL', stopLoss: 505 }), l, today),
    ).toEqual({ distance: 12, level: 488, dailyMoveLeft: 19 });
  });
});

describe('plannedProfit', () => {
  it('counts half at T1, half at T2, minus charges and slippage', () => {
    const plan = plannedProfit(signal(), 18);
    expect(plan.quantity).toBe(100);
    expect(plan.gross).toBeCloseTo(50 * 5 + 50 * 10, 6);
    expect(plan.slippage).toBeCloseTo(75, 6);
    expect(plan.charges).toBeGreaterThan(45);
    expect(plan.charges).toBeLessThan(60);
    expect(plan.net).toBeCloseTo(750 - 75 - plan.charges, 6);
  });

  it('cannot be raised by a target beyond the room', () => {
    const near = plannedProfit(signal(), 7);
    const far = plannedProfit(signal({ t2: 600 }), 7);
    expect(far.gross).toBeCloseTo(50 * 5 + 50 * 7, 6);
    expect(far.net).toBeCloseTo(near.net, 6);
  });

  it('uses the real order size: half size plans half the profit', () => {
    const half = plannedProfit(signal({ sizeMultiplier: 0.5 }), 18);
    expect(half.quantity).toBe(50);
    expect(half.gross).toBeCloseTo(375, 6);
  });

  it('is a planned loss for the Tata Steel signal of 21 December 2026', () => {
    const plan = plannedProfit(
      signal({
        side: 'SELL',
        entry: 161.33,
        stopLoss: 161.53,
        riskPerShare: 0.2,
        t1: 161.13,
        t2: 160.93,
        createdAt: istAt('10:10:01', '2026-12-21'),
      }),
      1.58,
    );
    expect(plan.quantity).toBe(309);
    expect(plan.gross).toBeCloseTo(154 * 0.2 + 155 * 0.4, 6);
    expect(plan.net).toBeLessThan(0);
  });
});

describe('checkTradePlan', () => {
  it('returns the very same result with every switch off (the default)', () => {
    const result = evaluateStock(exampleOneInput());
    expect(result.signal).toBeDefined();
    expect(checkTradePlan(result, exampleOneInput(), undefined)).toBe(result);
  });

  it('leaves a stock without a signal alone', () => {
    const input = exampleOneInput({ regime: undefined });
    const result = evaluateStock(input);
    expect(
      checkTradePlan(
        result,
        input,
        undefined,
        on('dayRank', 'room', 'plannedProfit'),
      ),
    ).toBe(result);
  });

  it('keeps a good trade and records the checks on the signal', () => {
    const { signal: kept, evaluation } = check(
      signal(),
      on('room', 'plannedProfit'),
    );
    expect(kept?.rules.map((r) => r.id)).toEqual(['ROOM', 'MIN_PROFIT']);
    expect(evaluation.outcome).toBe('SIGNAL');
  });

  it('ROOM: needs the smallest target the risk limits allow', () => {
    const smallest =
      (minimumMove(ratesFor('2026-12-17')).targetPct / 100) * 500;
    const tight = signal({ stopLoss: 499, riskPerShare: 1 });
    const withRoom = (room: number) =>
      check(
        tight,
        on('room'),
        levels({ pdh: 500 + room, pdl: 480, atrDaily: 40 }),
      );
    expect(withRoom(smallest).signal).toBeDefined();
    expect(withRoom(smallest - 0.01)).toMatchObject({
      evaluation: { outcome: 'SKIPPED', reason: 'trade plan failed: ROOM' },
    });
    expect(withRoom(smallest - 0.01).signal).toBeUndefined();
  });

  it('ROOM: needs 1.5 times the stop when that is more', () => {
    const withRoom = (room: number) =>
      check(
        signal(),
        on('room'),
        levels({ pdh: 500 + room, pdl: 480, atrDaily: 40 }),
      ).signal;
    expect(withRoom(7.5)).toBeDefined();
    expect(withRoom(7.4)).toBeUndefined();
  });

  it('MIN_PROFIT: passes at the limit and skips one paisa under it', () => {
    const { net } = plannedProfit(signal(), 18);
    const limit = (minRupees: number): RulesConfig => ({
      ...rules,
      plannedProfit: { ...rules.plannedProfit, enabled: true, minRupees },
    });
    expect(check(signal(), limit(net)).signal).toBeDefined();
    expect(check(signal(), limit(net + 0.01)).evaluation.reason).toBe(
      'trade plan failed: MIN_PROFIT',
    );
  });

  it('each switch works alone', () => {
    const poor = signal({ stopLoss: 499, riskPerShare: 1, t1: 501, t2: 502 });
    const ids = (config: RulesConfig) =>
      check(poor, config).evaluation.results.map((r) => r.id);
    expect(ids(on('room'))).toEqual(['ROOM']);
    expect(ids(on('plannedProfit'))).toEqual(['MIN_PROFIT']);
    expect(ids(on('dayRank'))).toEqual(['DAY_RANK']);
  });

  it('DAY_RANK: only the first `top` stocks may trade; unranked means not ranked yet', () => {
    const at = (rank: number) =>
      check(signal(), on('dayRank'), open, { rank, of: 40 }).signal;
    expect(at(rules.dayRank.top)).toBeDefined();
    expect(at(rules.dayRank.top + 1)).toBeUndefined();
    expect(check(signal(), on('dayRank')).signal).toBeDefined();
  });

  it('gives a sell the same answer as its mirrored buy', () => {
    const buy = exampleOneInput();
    const sell = mirrorInput(buy);
    const outcome = (input: typeof buy) =>
      checkTradePlan(evaluateStock(input), input, undefined, on('room'))
        .evaluation.outcome;
    expect(evaluateStock(sell).signal).toBeDefined();
    expect(outcome(sell)).toBe(outcome(buy));
  });

  it('skips when levels are missing', () => {
    const base = check(signal(), rules);
    const { evaluation } = checkTradePlan(
      base,
      { levels: undefined, window: today },
      undefined,
      on('room', 'plannedProfit'),
    );
    expect(evaluation.reason).toBe('trade plan failed: ROOM,MIN_PROFIT');
  });

  it('skips on a date without charge rates instead of throwing', () => {
    const old = signal({ createdAt: istAt('10:00:01', '2001-01-01') });
    expect(check(old, on('room', 'plannedProfit')).evaluation.outcome).toBe(
      'SKIPPED',
    );
  });
});

describe('COST_MULTIPLE', () => {
  const at = (minMultiple: number): RulesConfig => ({
    ...rules,
    costFilter: { ...rules.costFilter, enabled: true, minMultiple },
  });
  const verdict = (s: Signal, multiple = 3) =>
    check(s, at(multiple)).evaluation;

  it('is off by default', () => {
    expect(rules.costFilter.enabled).toBe(false);
    expect(verdict(signal()).results.map((r) => r.id)).toEqual([
      'COST_MULTIPLE',
    ]);
    expect(check(signal(), rules).evaluation.results).toEqual([]);
  });

  it('adds up every charge and slippage, for 100 shares bought at 500', () => {
    // Charges for 50,000 in and 51,000 out, plus 0.15% of 50,000 = 75.
    const c = computeCharges(50_000, 51_000, ratesFor('2026-12-17'));
    const cost = c.total + 75;
    const { detail } = verdict(signal()).results[0];
    expect(detail).toContain(
      `target gain ₹1000.00 = ${(1000 / cost).toFixed(
        2,
      )}x the cost ₹${cost.toFixed(2)}`,
    );
    expect(detail).toContain(`STT ₹${c.stt.toFixed(2)}`);
    expect(detail).toContain(`GST ₹${c.gst.toFixed(2)}`);
    expect(detail).toContain('slippage ₹75.00');
  });

  it('passes at exactly the multiple and rejects just above it', () => {
    const c = computeCharges(50_000, 51_000, ratesFor('2026-12-17'));
    const multiple = 1000 / (c.total + 75);
    expect(verdict(signal(), multiple).outcome).toBe('SIGNAL');
    expect(verdict(signal(), multiple + 0.001)).toMatchObject({
      outcome: 'SKIPPED',
      reason: 'trade plan failed: COST_MULTIPLE',
    });
  });

  it('rejects the ₹0.40 target on a ₹161 stock that started this rule', () => {
    const tata = signal({
      side: 'SELL',
      entry: 161.33,
      stopLoss: 161.53,
      riskPerShare: 0.2,
      t1: 161.13,
      t2: 160.93,
    });
    const { outcome, results } = verdict(tata);
    expect(outcome).toBe('SKIPPED');
    expect(results[0].detail).toContain('0.97x the cost');
  });

  it('skips without charge rates or a quantity', () => {
    const old = signal({ createdAt: new Date('2001-01-01T05:00:00Z') });
    expect(verdict(old).outcome).toBe('SKIPPED');
    expect(verdict(signal({ sizeMultiplier: 0 })).outcome).toBe('SKIPPED');
  });
});
