import * as fc from 'fast-check';
import { riskSignal } from '../../test/factories/risk';
import { rules, type RulesConfig } from '../config/rules';
import type { Signal } from '../types/signal';
import { computeCharges, ratesFor } from '../shared/charges';
import {
  newPosition,
  pnlOf,
  step,
  type CandleInfo,
  type PositionAction,
  type PositionCtx,
  type PositionEvent,
} from './positionMachine';

const RATES = ratesFor('2026-12-17');

/** Example 1: BUY 50 @ 500.65, stop 497.70, T1 503.60, T2 505.50. */
const signal = riskSignal({
  entry: 500.65,
  stopLoss: 497.7,
  riskPerShare: 2.95,
  t1: 503.6,
  t2: 505.5,
});

const candle = (overrides: Partial<CandleInfo> = {}): CandleInfo => ({
  close: 501,
  high: 501.5,
  low: 500.5,
  vwap: 500,
  ema9: 500.5,
  atr5: 3,
  recentLows: [500.2, 500.5],
  recentHighs: [501.2, 501.5],
  zones: [],
  ...overrides,
});

/** Applies events in order and collects every action. */
function run(initial: PositionCtx, events: PositionEvent[]) {
  let ctx = initial;
  const actions: PositionAction[] = [];
  for (const event of events) {
    const result = step(ctx, event);
    ctx = result.ctx;
    actions.push(...result.actions);
  }
  return { ctx, actions };
}

/** A position whose entry order filled completely (and is therefore finished). */
const filled = (qty = 50) =>
  run(newPosition(signal, qty, 0.05, RATES), [
    { type: 'ENTRY_FILL', qty, price: 500.65 },
    { type: 'ENTRY_CLOSED' },
  ]);
const afterT1 = () =>
  run(filled().ctx, [
    { type: 'TICK', price: 503.7 },
    { type: 'EXIT_FILL', qty: 25, price: 503.7, reason: 'T1' },
  ]);

describe('entry', () => {
  it('a new position waits for the entry fill', () => {
    const ctx = newPosition(signal, 50, 0.05, RATES);

    expect(ctx).toMatchObject({
      state: 'ENTRY_PENDING',
      openQty: 0,
      stop: 497.7,
      entryWorking: true,
    });
  });

  it('the first fill opens the position and places the protective stop for the filled quantity', () => {
    const { ctx, actions } = run(newPosition(signal, 50, 0.05, RATES), [
      { type: 'ENTRY_FILL', qty: 50, price: 500.65 },
    ]);

    expect(ctx).toMatchObject({
      state: 'OPEN_FULL',
      openQty: 50,
      entryQty: 50,
      entryPrice: 500.65,
    });
    expect(actions).toEqual([{ type: 'PLACE_STOP', qty: 50, trigger: 497.7 }]);
  });

  it('partial fills grow the stop to cover every filled share and average the price', () => {
    const { ctx, actions } = run(newPosition(signal, 50, 0.05, RATES), [
      { type: 'ENTRY_FILL', qty: 20, price: 500.6 },
      { type: 'ENTRY_FILL', qty: 30, price: 500.7 },
    ]);

    expect(ctx.entryPrice).toBeCloseTo(500.66, 10);
    expect(actions).toEqual([
      { type: 'PLACE_STOP', qty: 20, trigger: 497.7 },
      { type: 'MODIFY_STOP', qty: 50, trigger: 497.7 },
    ]);
  });

  it('an entry that closes without any fill cancels the position', () => {
    const { ctx } = run(newPosition(signal, 50, 0.05, RATES), [
      { type: 'ENTRY_CLOSED' },
    ]);

    expect(ctx).toMatchObject({ state: 'CANCELLED', entryWorking: false });
  });

  it('an entry that closes after a partial fill keeps the filled part open', () => {
    const { ctx } = run(newPosition(signal, 50, 0.05, RATES), [
      { type: 'ENTRY_FILL', qty: 20, price: 500.6 },
      { type: 'ENTRY_CLOSED' },
    ]);

    expect(ctx).toMatchObject({
      state: 'OPEN_FULL',
      openQty: 20,
      entryWorking: false,
    });
  });
});

describe('targets (M3, M4)', () => {
  it('does nothing below T1', () => {
    const { actions } = run(filled().ctx, [{ type: 'TICK', price: 503.55 }]);

    expect(actions).toEqual([]);
  });

  it('T1 sells 50% and, once filled, moves the stop to breakeven plus costs', () => {
    const t1 = run(filled().ctx, [{ type: 'TICK', price: 503.6 }]);
    expect(t1.actions).toEqual([{ type: 'EXIT', qty: 25, reason: 'T1' }]);

    const { ctx, actions } = afterT1();
    expect(ctx).toMatchObject({
      state: 'OPEN_HALF_BE',
      openQty: 25,
      t1Done: true,
      stop: 501.45,
    });
    expect(actions.at(-1)).toEqual({
      type: 'MODIFY_STOP',
      qty: 25,
      trigger: 501.45,
    });
    expect(ctx.realizedPnl).toBeCloseTo(25 * (503.7 - 500.65), 8);
  });

  it('the breakeven stop covers the actual charges of the shares left, and slippage', () => {
    const { ctx } = afterT1();
    const value = 25 * 500.65;
    const charges = computeCharges(value, value, RATES).total;
    const locked = 25 * (ctx.stop - 500.65);
    expect(locked).toBeGreaterThan(charges);
    expect(locked - charges).toBeCloseTo(value * 0.0005, 0);
  });

  it('the breakeven stop stays halfway to a very close T1, never at the price', () => {
    const tight = riskSignal({
      entry: 500,
      stopLoss: 499.4,
      riskPerShare: 0.6,
      t1: 500.6,
      t2: 501.2,
    });
    const { ctx } = run(newPosition(tight, 50, 0.05, RATES), [
      { type: 'ENTRY_FILL', qty: 50, price: 500 },
      { type: 'TICK', price: 500.6 },
      { type: 'EXIT_FILL', qty: 25, price: 500.6, reason: 'T1' },
    ]);
    expect(ctx.stop).toBe(500.3);
  });

  it('asks for the T1 exit only once', () => {
    const { actions } = run(filled().ctx, [
      { type: 'TICK', price: 503.6 },
      { type: 'TICK', price: 503.9 },
    ]);

    expect(actions).toEqual([{ type: 'EXIT', qty: 25, reason: 'T1' }]);
  });

  it('one share cannot be split: the partial is skipped but breakeven is still set', () => {
    const one = run(newPosition(signal, 1, 0.05, RATES), [
      { type: 'ENTRY_FILL', qty: 1, price: 500.65 },
    ]);

    const { ctx, actions } = run(one.ctx, [{ type: 'TICK', price: 503.7 }]);

    expect(actions).toEqual([{ type: 'MODIFY_STOP', qty: 1, trigger: 501.45 }]);
    expect(ctx.state).toBe('OPEN_HALF_BE');
  });

  it('T2 exits everything', () => {
    const { actions } = run(afterT1().ctx, [{ type: 'TICK', price: 505.5 }]);

    expect(actions).toEqual([{ type: 'EXIT', qty: 25, reason: 'TARGET' }]);
  });

  it('a gap through both targets exits fully at once instead of taking a partial first', () => {
    const { actions } = run(filled().ctx, [{ type: 'TICK', price: 507 }]);

    expect(actions).toEqual([{ type: 'EXIT', qty: 50, reason: 'TARGET' }]);
  });

  it('closing fill realizes the profit and closes the position', () => {
    const { ctx } = run(afterT1().ctx, [
      { type: 'TICK', price: 505.5 },
      { type: 'EXIT_FILL', qty: 25, price: 505.45, reason: 'TARGET' },
    ]);

    expect(ctx).toMatchObject({
      state: 'CLOSED',
      openQty: 0,
      exitReason: 'TARGET',
    });
    expect(ctx.realizedPnl).toBeCloseTo(25 * 3.05 + 25 * 4.8, 8);
  });
});

describe('stop (M1)', () => {
  it('the broker stop fill closes the position with the loss', () => {
    const { ctx } = run(filled().ctx, [
      { type: 'STOP_FILLED', qty: 50, price: 497.65 },
    ]);

    expect(ctx).toMatchObject({
      state: 'CLOSED',
      exitReason: 'STOP',
      openQty: 0,
    });
    expect(ctx.realizedPnl).toBeCloseTo(50 * (497.65 - 500.65), 8);
  });

  it('cancels a still-working entry order when the stop closes the position', () => {
    const partial = run(newPosition(signal, 50, 0.05, RATES), [
      { type: 'ENTRY_FILL', qty: 20, price: 500.65 },
    ]).ctx;

    const { ctx, actions } = run(partial, [
      { type: 'STOP_FILLED', qty: 20, price: 497.65 },
    ]);

    expect(actions.at(-1)).toEqual({ type: 'CANCEL_ENTRY' });
    expect(ctx.entryWorking).toBe(false);
  });

  it('a stop that cannot be placed closes the position at market (UNPROTECTED)', () => {
    const { actions } = run(filled().ctx, [{ type: 'STOP_FAILED' }]);

    expect(actions.at(-1)).toEqual({
      type: 'EXIT',
      qty: 50,
      reason: 'UNPROTECTED',
    });
  });

  it('ignores everything after the position is closed', () => {
    const closed = run(filled().ctx, [
      { type: 'STOP_FILLED', qty: 50, price: 497.65 },
    ]).ctx;

    const { actions } = run(closed, [
      { type: 'TICK', price: 510 },
      { type: 'SQUARE_OFF' },
      { type: 'CANDLE', candle: candle() },
    ]);

    expect(actions).toEqual([]);
  });
});

describe('hard exits (M2, kill switch)', () => {
  it('SQUARE_OFF exits all open shares', () => {
    const { actions } = run(filled().ctx, [{ type: 'SQUARE_OFF' }]);

    expect(actions).toEqual([{ type: 'EXIT', qty: 50, reason: 'SQUARE_OFF' }]);
  });

  it('KILL_SWITCH exits all open shares', () => {
    const { actions } = run(filled().ctx, [{ type: 'KILL_SWITCH' }]);

    expect(actions).toEqual([{ type: 'EXIT', qty: 50, reason: 'KILL_SWITCH' }]);
  });

  it('a hard exit while the entry is still pending only cancels the entry', () => {
    const { ctx, actions } = run(newPosition(signal, 50, 0.05, RATES), [
      { type: 'KILL_SWITCH' },
    ]);

    expect(actions).toEqual([{ type: 'CANCEL_ENTRY' }]);
    expect(ctx.exiting).toBe('KILL_SWITCH');
  });

  it('a late fill after a hard exit was requested is placed with a stop and closed at once', () => {
    const { actions } = run(newPosition(signal, 50, 0.05, RATES), [
      { type: 'KILL_SWITCH' },
      { type: 'ENTRY_FILL', qty: 10, price: 500.65 },
    ]);

    expect(actions).toEqual([
      { type: 'CANCEL_ENTRY' },
      { type: 'PLACE_STOP', qty: 10, trigger: 497.7 },
      { type: 'EXIT', qty: 10, reason: 'KILL_SWITCH' },
    ]);
  });

  it('also cancels a partially filled entry that is still working', () => {
    const partial = run(newPosition(signal, 50, 0.05, RATES), [
      { type: 'ENTRY_FILL', qty: 20, price: 500.65 },
    ]).ctx;

    const { actions } = run(partial, [{ type: 'SQUARE_OFF' }]);

    expect(actions).toEqual([
      { type: 'CANCEL_ENTRY' },
      { type: 'EXIT', qty: 20, reason: 'SQUARE_OFF' },
    ]);
  });

  it('never issues a second exit while one is in flight', () => {
    const { actions } = run(filled().ctx, [
      { type: 'SQUARE_OFF' },
      { type: 'KILL_SWITCH' },
      { type: 'TICK', price: 510 },
      { type: 'NEWS', sentiment: -1 },
    ]);

    expect(actions.filter((a) => a.type === 'EXIT')).toHaveLength(1);
  });
});

describe('candle exits (M5, M6)', () => {
  it.each([
    ['close 0.2 ATR5 below VWAP is not yet enough', 499.4, false], // vwap 500 - 0.6
    ['close just below the threshold exits', 499.39, true],
  ])('M5 VWAP lost: %s', (_name, close, exits) => {
    const { actions } = run(filled().ctx, [
      { type: 'CANDLE', candle: candle({ close, low: 499 }) },
    ]);

    expect(actions).toEqual(
      exits ? [{ type: 'EXIT', qty: 50, reason: 'VWAP_LOST' }] : [],
    );
  });

  it('M5 also applies after T1', () => {
    const { actions } = run(afterT1().ctx, [
      { type: 'CANDLE', candle: candle({ close: 499 }) },
    ]);

    expect(actions).toEqual([{ type: 'EXIT', qty: 25, reason: 'VWAP_LOST' }]);
  });

  it('M6 time stop: after 12 candles below +0.5R the position is closed', () => {
    const candles: PositionEvent[] = Array.from({ length: 12 }, () => ({
      type: 'CANDLE' as const,
      candle: candle({ close: 501.2 }), // +0.55 / 2.95 = 0.19R
    }));

    const { actions, ctx } = run(filled().ctx, candles);

    expect(ctx.candlesOpen).toBe(12);
    expect(actions).toEqual([{ type: 'EXIT', qty: 50, reason: 'TIME_STOP' }]);
  });

  it('M6 does not exit at +0.5R or better, nor before 12 candles', () => {
    const goodCandles: PositionEvent[] = Array.from({ length: 12 }, () => ({
      type: 'CANDLE' as const,
      candle: candle({ close: 502.125 }), // exactly +0.5R
    }));
    expect(run(filled().ctx, goodCandles).actions).toEqual([]);

    const early: PositionEvent[] = Array.from({ length: 11 }, () => ({
      type: 'CANDLE' as const,
      candle: candle({ close: 501.2 }),
    }));
    expect(run(filled().ctx, early).actions).toEqual([]);
  });

  it('M6 does not apply once T1 is done', () => {
    const candles: PositionEvent[] = Array.from({ length: 14 }, () => ({
      type: 'CANDLE' as const,
      candle: candle({ close: 501, ema9: 490, recentLows: [495, 495] }),
    }));

    const { actions } = run(afterT1().ctx, candles);

    expect(actions.filter((a) => a.type === 'EXIT')).toEqual([]);
  });
});

describe('adverse news (M7)', () => {
  it.each([
    [-0.5, true],
    [-0.49, false],
    [0.9, false],
  ])('sentiment %s against a long -> exits=%s', (sentiment, exits) => {
    const { actions } = run(filled().ctx, [{ type: 'NEWS', sentiment }]);

    expect(actions).toEqual(
      exits ? [{ type: 'EXIT', qty: 50, reason: 'NEWS' }] : [],
    );
  });

  it('news in the position direction never triggers an exit (short sees positive news as against)', () => {
    const short = run(
      newPosition(
        riskSignal({
          side: 'SELL',
          entry: 500,
          stopLoss: 503,
          riskPerShare: 3,
          t1: 497,
          t2: 494,
        }),
        10,
        0.05,
        RATES,
      ),
      [{ type: 'ENTRY_FILL', qty: 10, price: 500 }],
    ).ctx;

    expect(run(short, [{ type: 'NEWS', sentiment: 0.5 }]).actions).toEqual([
      { type: 'EXIT', qty: 10, reason: 'NEWS' },
    ]);
    expect(run(short, [{ type: 'NEWS', sentiment: -0.9 }]).actions).toEqual([]);
  });
});

describe('trailing and stall (M8, M9, M10)', () => {
  it('M8 trails to the highest of the last-2-candle low and EMA9 minus buffers, only upwards', () => {
    // after T1 the stop is 501.45. lows [501.6, 502.1] - 0.30 buffer = 501.30; ema9 503 - 0.6 = 502.40
    const { ctx, actions } = run(afterT1().ctx, [
      {
        type: 'CANDLE',
        candle: candle({ close: 504, ema9: 503, recentLows: [501.6, 502.1] }),
      },
    ]);

    expect(ctx.stop).toBe(502.4);
    expect(actions.at(-1)).toEqual({
      type: 'MODIFY_STOP',
      qty: 25,
      trigger: 502.4,
    });
  });

  it('M10 never moves the stop backwards', () => {
    const trailed = run(afterT1().ctx, [
      {
        type: 'CANDLE',
        candle: candle({ close: 504, ema9: 503, recentLows: [501.6, 502.1] }),
      },
    ]).ctx;

    const { ctx, actions } = run(trailed, [
      {
        type: 'CANDLE',
        candle: candle({ close: 503.5, ema9: 500, recentLows: [499, 499] }),
      },
    ]);

    expect(ctx.stop).toBe(502.4);
    expect(actions.filter((a) => a.type === 'MODIFY_STOP')).toEqual([]);
  });

  it('never trails to or beyond the current price', () => {
    const { ctx, actions } = run(afterT1().ctx, [
      {
        type: 'CANDLE',
        candle: candle({ close: 501.5, ema9: 505, recentLows: [501.4, 501.4] }),
      },
    ]);

    expect(ctx.stop).toBe(501.45);
    expect(
      actions.filter((a) => a.type === 'MODIFY_STOP' && a.trigger > 501.45),
    ).toEqual([]);
  });

  it('does not trail before T1', () => {
    const { actions } = run(filled().ctx, [
      {
        type: 'CANDLE',
        candle: candle({ close: 502, ema9: 502, recentLows: [501.5, 501.5] }),
      },
    ]);

    expect(actions).toEqual([]);
  });

  it('M9 a stall at a level followed by a close back below it tightens the stop to the stall candle low', () => {
    // level 505 reached within 0.3 (high 504.8) but the close is below: stall candle low 503.1
    const stalled = run(afterT1().ctx, [
      {
        type: 'CANDLE',
        candle: candle({
          close: 504.2,
          high: 504.8,
          low: 503.1,
          ema9: 500,
          recentLows: [499, 499],
          zones: [505],
        }),
      },
    ]).ctx;
    expect(stalled.stall).toEqual({ level: 505, low: 503.1 });

    const { ctx, actions } = run(stalled, [
      {
        type: 'CANDLE',
        candle: candle({
          close: 504,
          high: 504.5,
          low: 503.4,
          ema9: 500,
          recentLows: [499, 499],
          zones: [505],
        }),
      },
    ]);

    expect(ctx.stop).toBe(503.1);
    expect(ctx.stall).toBeUndefined();
    expect(actions.at(-1)).toEqual({
      type: 'MODIFY_STOP',
      qty: 25,
      trigger: 503.1,
    });
  });

  it('M9 does nothing when the next candle breaks above the level', () => {
    const stalled = run(afterT1().ctx, [
      {
        type: 'CANDLE',
        candle: candle({
          close: 504.2,
          high: 504.8,
          low: 503.1,
          ema9: 500,
          recentLows: [499, 499],
          zones: [505],
        }),
      },
    ]).ctx;

    const { ctx } = run(stalled, [
      {
        type: 'CANDLE',
        candle: candle({
          close: 505.5,
          high: 506,
          low: 504.5,
          ema9: 500,
          recentLows: [499, 499],
          zones: [505],
        }),
      },
    ]);

    expect(ctx.stop).toBe(501.45);
    expect(ctx.stall).toBeUndefined();
  });
});

describe('short positions mirror long ones', () => {
  const mirror = (price: number) => 1_000 - price;
  const shortSignal = riskSignal({
    side: 'SELL',
    entry: mirror(500.65),
    stopLoss: mirror(497.7),
    riskPerShare: 2.95,
    t1: mirror(503.6),
    t2: mirror(505.5),
  });

  it('T1, breakeven, and stop fills are mirrored', () => {
    const { ctx, actions } = run(newPosition(shortSignal, 50, 0.05, RATES), [
      { type: 'ENTRY_FILL', qty: 50, price: mirror(500.65) },
      { type: 'TICK', price: mirror(503.7) },
      { type: 'EXIT_FILL', qty: 25, price: mirror(503.7), reason: 'T1' },
    ]);

    expect(actions).toEqual(
      [
        { type: 'PLACE_STOP', qty: 50, trigger: mirror(497.7) },
        { type: 'EXIT', qty: 25, reason: 'T1' },
        { type: 'MODIFY_STOP', qty: 25, trigger: mirror(501.45) + 0 },
      ].map((a) => ({
        ...a,
        ...(a.type === 'MODIFY_STOP' ? { trigger: 498.55 } : {}),
      })),
    );
    expect(ctx.state).toBe('OPEN_HALF_BE');
    expect(ctx.realizedPnl).toBeCloseTo(25 * (503.7 - 500.65), 8);
  });

  it('computes unrealized profit with the sign of the side', () => {
    const { ctx } = run(newPosition(shortSignal, 10, 0.05, RATES), [
      { type: 'ENTRY_FILL', qty: 10, price: 499.35 },
      { type: 'TICK', price: 498.35 },
    ]);

    expect(pnlOf(ctx)).toEqual({ realized: 0, unrealized: 10 });
  });
});

describe('invariants over random event sequences (property based)', () => {
  const eventArb: fc.Arbitrary<PositionEvent> = fc.oneof(
    fc.record({
      type: fc.constant('TICK' as const),
      price: fc.double({ min: 480, max: 520, noNaN: true }),
    }),
    fc.record({
      type: fc.constant('CANDLE' as const),
      candle: fc.record({
        close: fc.double({ min: 485, max: 515, noNaN: true }),
        high: fc.double({ min: 485, max: 516, noNaN: true }),
        low: fc.double({ min: 484, max: 515, noNaN: true }),
        vwap: fc.double({ min: 490, max: 510, noNaN: true }),
        ema9: fc.double({ min: 490, max: 510, noNaN: true }),
        atr5: fc.double({ min: 0.5, max: 5, noNaN: true }),
        recentLows: fc.array(fc.double({ min: 480, max: 515, noNaN: true }), {
          minLength: 1,
          maxLength: 2,
        }),
        recentHighs: fc.array(fc.double({ min: 485, max: 520, noNaN: true }), {
          minLength: 1,
          maxLength: 2,
        }),
        zones: fc.array(fc.double({ min: 480, max: 520, noNaN: true }), {
          maxLength: 3,
        }),
      }),
    }),
    fc.record({
      type: fc.constant('NEWS' as const),
      sentiment: fc.double({ min: -1, max: 1, noNaN: true }),
    }),
    fc.constant({ type: 'SQUARE_OFF' as const }),
    fc.constant({ type: 'KILL_SWITCH' as const }),
    fc.record({
      type: fc.constant('STOP_FILLED' as const),
      qty: fc.integer({ min: 1, max: 50 }),
      price: fc.double({ min: 480, max: 500, noNaN: true }),
    }),
    fc.record({
      type: fc.constant('EXIT_FILL' as const),
      qty: fc.integer({ min: 1, max: 50 }),
      price: fc.double({ min: 480, max: 520, noNaN: true }),
      reason: fc.constantFrom(
        'T1' as const,
        'TARGET' as const,
        'VWAP_LOST' as const,
      ),
    }),
  );

  const sides = fc.constantFrom('BUY' as const, 'SELL' as const);

  it('the stop only moves in favour, open quantity stays valid, a closed position stays closed', () => {
    fc.assert(
      fc.property(
        sides,
        fc.array(eventArb, { maxLength: 40 }),
        (side, events) => {
          const dir = side === 'BUY' ? 1 : -1;
          const sig = riskSignal(
            side === 'BUY'
              ? {
                  side,
                  entry: 500,
                  stopLoss: 497,
                  riskPerShare: 3,
                  t1: 503,
                  t2: 506,
                }
              : {
                  side,
                  entry: 500,
                  stopLoss: 503,
                  riskPerShare: 3,
                  t1: 497,
                  t2: 494,
                },
          );
          let ctx = step(newPosition(sig, 50, 0.05, RATES), {
            type: 'ENTRY_FILL',
            qty: 50,
            price: 500,
          }).ctx;
          let stop = ctx.stop;
          let exits = 0;
          for (const event of events) {
            const before = ctx;
            const result = step(ctx, event);
            ctx = result.ctx;
            if (before.state === 'CLOSED') {
              expect(result.actions).toEqual([]);
              expect(ctx.state).toBe('CLOSED');
            }
            // S7 / M10: the stop never moves against the trade
            expect(dir * (ctx.stop - stop)).toBeGreaterThanOrEqual(-1e-9);
            stop = ctx.stop;
            expect(ctx.openQty).toBeGreaterThanOrEqual(0);
            expect(ctx.openQty).toBeLessThanOrEqual(ctx.entryQty);
            // at most one full exit is ever requested
            exits += result.actions.filter(
              (a) => a.type === 'EXIT' && a.reason !== 'T1',
            ).length;
            for (const action of result.actions) {
              if (action.type === 'MODIFY_STOP') {
                expect(action.qty).toBeLessThanOrEqual(ctx.entryQty);
              }
            }
          }
          expect(exits).toBeLessThanOrEqual(
            1 + events.filter((e) => e.type === 'EXIT_FILL').length,
          );
        },
      ),
      { numRuns: 1_500 },
    );
  });
});

describe('exit retries', () => {
  it('a failed T1 exit is requested again on the next qualifying tick', () => {
    const attempt = run(filled().ctx, [{ type: 'TICK', price: 503.7 }]);
    expect(attempt.actions).toContainEqual(
      expect.objectContaining({ type: 'EXIT', reason: 'T1' }),
    );

    const failed = run(attempt.ctx, [{ type: 'EXIT_FAILED', reason: 'T1' }]);
    const retry = run(failed.ctx, [{ type: 'TICK', price: 503.8 }]);

    expect(failed.ctx.exiting).toBeUndefined();
    expect(retry.actions).toContainEqual(
      expect.objectContaining({ type: 'EXIT', reason: 'T1' }),
    );
  });
});

describe('practice trades', () => {
  const practice = { ...signal, setup: 'PRACTICE_ORB' as const };
  const open = () =>
    run(newPosition(practice, 50, 0.05, RATES), [
      { type: 'ENTRY_FILL', qty: 50, price: 500.65 },
      { type: 'ENTRY_CLOSED' },
    ]).ctx;

  it('ignore the VWAP exit, the time stop and trailing', () => {
    const slow = Array.from({ length: 15 }, () => ({
      type: 'CANDLE' as const,
      candle: candle({ close: 499.5, vwap: 505 }),
    }));
    expect(run(open(), slow).actions).toEqual([]);

    const half = run(open(), [
      { type: 'TICK', price: 503.7 },
      { type: 'EXIT_FILL', qty: 25, price: 503.7, reason: 'T1' },
    ]).ctx;
    expect(half.state).toBe('OPEN_HALF_BE');
    expect(
      run(half, [
        { type: 'CANDLE', candle: candle({ close: 505, recentLows: [504] }) },
      ]).actions,
    ).toEqual([]);
  });

  it('still close at the target, on the kill switch and at square-off', () => {
    for (const [event, reason] of [
      [{ type: 'TICK', price: 506 }, 'TARGET'],
      [{ type: 'KILL_SWITCH' }, 'KILL_SWITCH'],
      [{ type: 'SQUARE_OFF' }, 'SQUARE_OFF'],
    ] as Array<[PositionEvent, string]>) {
      expect(run(open(), [event]).actions).toEqual([
        { type: 'EXIT', qty: 50, reason },
      ]);
    }
  });
});

describe('a trade with one target for the whole position (biggerMoves)', () => {
  const single = { ...signal, t1: 505.5, t2: 505.5 };
  const open = () =>
    run(newPosition(single, 50, 0.05, RATES), [
      { type: 'ENTRY_FILL', qty: 50, price: 500.65 },
      { type: 'ENTRY_CLOSED' },
    ]);

  it('sells everything at the target, with no half exit on the way', () => {
    expect(run(open().ctx, [{ type: 'TICK', price: 504 }]).actions).toEqual([]);
    expect(run(open().ctx, [{ type: 'TICK', price: 505.5 }]).actions).toEqual([
      { type: 'EXIT', qty: 50, reason: 'TARGET' },
    ]);
  });

  it('is not closed by a small move below VWAP, which closes a normal trade', () => {
    const candle = {
      close: 499,
      high: 500,
      low: 498.8,
      vwap: 501,
      ema9: 500,
      atr5: 2,
      recentLows: [498.8],
      recentHighs: [500],
      zones: [],
    };
    const event: PositionEvent = { type: 'CANDLE', candle };
    expect(run(open().ctx, [event]).actions).toEqual([]);
    expect(run(filled().ctx, [event]).actions).toEqual([
      { type: 'EXIT', qty: 50, reason: 'VWAP_LOST' },
    ]);
  });
});

describe('nextLevel and volumeExit', () => {
  const both = (next: boolean, volume: boolean): RulesConfig => ({
    ...rules,
    nextLevel: { ...rules.nextLevel, enabled: next },
    volumeExit: { ...rules.volumeExit, enabled: volume },
  });
  const play = (
    initial: PositionCtx,
    events: PositionEvent[],
    config: RulesConfig,
  ) =>
    events.reduce(
      (all, event) => {
        const { ctx, actions } = step(all.ctx, event, config);
        return { ctx, actions: [...all.actions, ...actions] };
      },
      { ctx: initial, actions: [] as PositionAction[] },
    );
  // Buy 50 at 500, stop 496, one target 509.5 just before 510.
  const open = (over: Partial<Signal> = {}) =>
    play(
      newPosition(
        {
          ...signal,
          stopLoss: 496,
          riskPerShare: 4,
          t1: 509.5,
          t2: 509.5,
          ...over,
        },
        50,
        0.05,
        RATES,
      ),
      [{ type: 'ENTRY_FILL', qty: 50, price: 500 }, { type: 'ENTRY_CLOSED' }],
      rules,
    ).ctx;
  const close = (o: Partial<CandleInfo>): PositionEvent => ({
    type: 'CANDLE',
    candle: candle({ volRatio: 1.2, levels: [504, 510, 520], ...o }),
  });
  const NEXT = both(true, false);

  it('moves the stop up behind a level broken on volume', () => {
    const { ctx, actions } = play(open(), [close({ close: 505 })], NEXT);
    // 504 - 0.2%
    expect(actions).toEqual([{ type: 'MODIFY_STOP', qty: 50, trigger: 503 }]);
    expect(ctx.t2).toBe(509.5);
  });

  it('ignores a break without volume, and does nothing when off', () => {
    const weak = close({ close: 505, volRatio: 1.19 });
    expect(play(open(), [weak], NEXT).actions).toEqual([]);
    expect(play(open(), [close({ close: 505 })], rules).actions).toEqual([]);
  });

  it('locks the profit at the target, then goes on to the next level', () => {
    const { ctx, actions } = play(
      open(),
      [{ type: 'TICK', price: 509.6 }, close({ close: 511 })],
      NEXT,
    );
    expect(actions).toEqual([
      { type: 'MODIFY_STOP', qty: 50, trigger: 508.25 },
      { type: 'MODIFY_STOP', qty: 50, trigger: 509 },
    ]);
    // 520 - 0.1%, still one target
    expect(ctx).toMatchObject({ t1: 519.5, t2: 519.5, targetTouched: false });
  });

  it.each([
    ['the close is not beyond the level', { close: 509.8 }],
    ['the volume is weak', { close: 511, volRatio: 1 }],
    ['there is no further level', { close: 511, levels: [504, 510] }],
  ])('takes the profit at the target when %s', (_why, over) => {
    const { actions } = play(
      open(),
      [{ type: 'TICK', price: 509.6 }, close(over)],
      NEXT,
    );
    expect(actions[actions.length - 1]).toEqual({
      type: 'EXIT',
      qty: 50,
      reason: 'TARGET',
    });
  });

  it('mirrors for a sell', () => {
    const { actions } = play(
      open({ side: 'SELL', stopLoss: 504, t1: 490.5, t2: 490.5 }),
      [close({ close: 495, levels: [496, 490, 480] })],
      NEXT,
    );
    expect(actions).toEqual([{ type: 'MODIFY_STOP', qty: 50, trigger: 497 }]);
  });

  const against: Partial<CandleInfo> = {
    open: 502,
    high: 502.5,
    close: 500.1,
    low: 500,
    volRatio: 1.8,
    recentLows: [501, 500],
  };
  const VOLUME = both(false, true);

  it('closes on a heavy candle against the trade, for one or two targets', () => {
    const exits = [{ type: 'EXIT', qty: 50, reason: 'VOLUME' }];
    expect(play(open(), [close(against)], VOLUME).actions).toEqual(exits);
    expect(play(filled().ctx, [close(against)], VOLUME).actions).toEqual(exits);
  });

  it.each([
    ['volume is lower', { volRatio: 1.79 }],
    ['the candle rose', { open: 499.9 }],
    ['the body is small', { high: 505 }],
    ['the close is not below the candle before', { recentLows: [500.1, 500] }],
  ])('stays in when %s', (_why, over) => {
    const event = close({ ...against, ...over });
    expect(play(open(), [event], VOLUME).actions).toEqual([]);
  });

  it('is off by default and leaves practice trades alone', () => {
    expect(rules.volumeExit.enabled || rules.nextLevel.enabled).toBe(false);
    expect(play(open(), [close(against)], rules).actions).toEqual([]);
    const practice = open({ setup: 'PRACTICE_ORB', t1: 505 });
    expect(play(practice, [close(against)], VOLUME).actions).toEqual([]);
  });
});
