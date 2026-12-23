import { rules } from '../../config/rules';
import {
  breakoutInput,
  exampleOneInput,
  istAt,
  mirrorInput,
  orbInput,
  requireLevels,
} from '../../../test/factories/signals';
import { contextFrom } from '../../../test/factories/context';
import type { EvaluationInput } from '../evaluate';
import type { SetupEvaluation } from '../context';
import { evaluateBreakout } from './breakout';
import { evaluateOrb } from './orb';
import { evaluatePullback } from './pullback';
import type { IndicatorSnapshot } from '../../types/indicators';

const passed = (e: SetupEvaluation, id: string) =>
  e.results.find((r) => r.id === id)?.passed;

/** Replaces the evaluated (last) candle and keeps `window` consistent. */
function withCandle(
  input: EvaluationInput,
  changes: Partial<IndicatorSnapshot>,
): EvaluationInput {
  const candle = { ...input.snapshot, ...changes };
  return {
    ...input,
    snapshot: candle,
    window: [...input.window.slice(0, -1), candle],
  };
}

/** rules with the time-of-day volume ratio switched on (experiment volByTimeOfDay). */
const timeOfDay = {
  ...rules,
  volume: { ...rules.volume, basis: 'TIME_OF_DAY' as const },
};
const detailOf = (e: SetupEvaluation, id: string) =>
  e.results.find((r) => r.id === id)?.detail ?? '';

describe('Setup A: ORB (A1-A6)', () => {
  const run = (input: EvaluationInput, side: 'BUY' | 'SELL' = 'BUY') =>
    evaluateOrb(contextFrom(input), side);

  it('fires on a clean breakout with the spec entry, structure stop and validity', () => {
    const evaluation = run(orbInput());

    expect(evaluation.candidate).toEqual({
      setup: 'ORB',
      side: 'BUY',
      entryType: 'STOP',
      entry: 503.25, // breakout candle high 503.20 + 1 tick
      structureStop: 501.6, // max(ORL 497, candle low 501.60)
      validCandles: 2,
    });
  });

  it.each([
    [
      'A1 bias',
      (i: EvaluationInput) => ({ ...i, bias: 'SHORT' as const }),
      'A1',
    ],
    [
      'A2 too tight',
      (i: EvaluationInput) => ({
        ...i,
        levels: { ...requireLevels(i), orSize: 2.49 },
      }),
      'A2',
    ],
    [
      'A2 too wide',
      (i: EvaluationInput) => ({
        ...i,
        levels: { ...requireLevels(i), orSize: 6.01 },
      }),
      'A2',
    ],
    [
      'A3 close at ORH (not beyond)',
      (i: EvaluationInput) => withCandle(i, { close: 502, high: 503 }),
      'A3',
    ],
    [
      'A4 volume 1.49',
      (i: EvaluationInput) => withCandle(i, { volRatio: 1.49 }),
      'A4',
    ],
    [
      'A5 below VWAP',
      (i: EvaluationInput) => withCandle(i, { vwap: 503.5 }),
      'A5',
    ],
    [
      'A6 chasing',
      (i: EvaluationInput) => withCandle(i, { close: 503.55, high: 503.6 }),
      'A6',
    ],
  ])('%s fails exactly that rule', (_name, mutate, id) => {
    const evaluation = run(mutate(orbInput()));

    expect(passed(evaluation, id)).toBe(false);
    expect(evaluation.candidate).toBeUndefined();
  });

  it.each([
    ['A2 lower bound 0.125 x ATRdaily', { orSize: 2.5 }, true],
    ['A2 upper bound 0.3 x ATRdaily', { orSize: 6 }, true],
  ])('boundary %s is inclusive', (_name, levelChange, expected) => {
    const base = orbInput();
    const evaluation = run({
      ...base,
      levels: { ...requireLevels(base), ...levelChange },
    });

    expect(passed(evaluation, 'A2')).toBe(expected);
  });

  it('A3 needs a strictly higher close and A6 allows exactly 0.5 x ATR5', () => {
    expect(
      passed(run(withCandle(orbInput(), { close: 502.05, high: 502.3 })), 'A3'),
    ).toBe(true);
    expect(
      passed(run(withCandle(orbInput(), { close: 503.5, high: 503.6 })), 'A6'),
    ).toBe(true);
  });

  it.each([
    ['before 09:30', '09:25', false],
    ['at 09:30', '09:30', true],
    ['at 10:30', '10:30', true],
    ['after 10:30', '10:35', false],
  ])('time window: %s', (_name, end, eligible) => {
    const input = orbInput();
    const candle = { ...input.snapshot, ts: istAt(`${end}:00`) };
    const evaluation = run({ ...input, snapshot: candle, window: [candle] });

    expect(passed(evaluation, 'A_WINDOW')).toBe(eligible);
  });

  it.each([
    ['range-likely day', { dayType: 'RANGE_LIKELY' as const }, 'A_DAYTYPE'],
    ['gap above 2%', { gapPct: 2.01 }, 'A_GAP'],
    ['gap below -2%', { gapPct: -2.01 }, 'A_GAP'],
  ])('is not eligible on a %s', (_name, change, id) => {
    const base = orbInput();
    const evaluation = run({
      ...base,
      levels: { ...requireLevels(base), ...change },
    });

    expect(evaluation.eligible).toBe(false);
    expect(passed(evaluation, id)).toBe(false);
  });

  describe('dayTypeGate CPR_OR_TREND (experiment)', () => {
    const trendGate = {
      ...rules,
      orb: { ...rules.orb, dayTypeGate: 'CPR_OR_TREND' as const },
    };
    const rangeDay = (regime: 'TREND_UP' | 'TREND_DOWN' | 'SIDEWAYS') => {
      const base = orbInput();
      return {
        ...base,
        regime,
        levels: { ...requireLevels(base), dayType: 'RANGE_LIKELY' as const },
      };
    };

    it('lets ORB run on a CPR range day when Nifty trends in the trade direction', () => {
      const evaluation = evaluateOrb(
        contextFrom(rangeDay('TREND_UP')),
        'BUY',
        trendGate,
      );
      expect(passed(evaluation, 'A_DAYTYPE')).toBe(true);
      expect(evaluation.candidate?.setup).toBe('ORB');
    });

    it('still blocks a range day against or without a trend', () => {
      for (const regime of ['TREND_DOWN', 'SIDEWAYS'] as const) {
        const evaluation = evaluateOrb(
          contextFrom(rangeDay(regime)),
          'BUY',
          trendGate,
        );
        expect(passed(evaluation, 'A_DAYTYPE')).toBe(false);
      }
    });

    it('is off by default (CPR only)', () => {
      const evaluation = evaluateOrb(contextFrom(rangeDay('TREND_UP')), 'BUY');
      expect(passed(evaluation, 'A_DAYTYPE')).toBe(false);
    });
  });

  describe('volume basis TIME_OF_DAY (experiment)', () => {
    it('A4 passes on a candle busy for its time slot, though quiet against the last 20', () => {
      const input = withCandle(orbInput(), {
        volRatio: 0.8,
        volRatioTod: 1.6,
        volTodSessions: 10,
      });
      expect(passed(run(input), 'A4')).toBe(false);
      const evaluation = evaluateOrb(contextFrom(input), 'BUY', timeOfDay);
      expect(passed(evaluation, 'A4')).toBe(true);
      expect(detailOf(evaluation, 'A4')).toMatch(
        /^volume ratio 1\.6 >= 1\.5 \[1\.60x usual for/,
      );
    });

    it('A4 fails a candle quiet for its slot, though busy against the last 20', () => {
      const input = withCandle(orbInput(), {
        volRatio: 2,
        volRatioTod: 0.9,
        volTodSessions: 10,
      });
      expect(passed(run(input), 'A4')).toBe(true);
      expect(
        passed(evaluateOrb(contextFrom(input), 'BUY', timeOfDay), 'A4'),
      ).toBe(false);
    });

    it('A4 falls back to the rolling ratio without enough sessions', () => {
      const input = withCandle(orbInput(), {
        volRatio: 0.8,
        volRatioTod: 3,
        volTodSessions: 4,
      });
      const evaluation = evaluateOrb(contextFrom(input), 'BUY', timeOfDay);
      expect(passed(evaluation, 'A4')).toBe(false);
      expect(detailOf(evaluation, 'A4')).toContain('fallback');
    });
  });

  it('a gap of exactly 2% is still allowed', () => {
    const base = orbInput();

    expect(
      run({ ...base, levels: { ...requireLevels(base), gapPct: 2 } }).candidate,
    ).toBeDefined();
  });

  it('fails loudly when the opening range is not available', () => {
    const base = orbInput();
    const levels = {
      ...requireLevels(base),
      orh: undefined,
      orl: undefined,
      orSize: undefined,
    };

    const evaluation = run({ ...base, levels });

    expect(evaluation.eligible).toBe(false);
    expect(evaluation.results.find((r) => r.id === 'A2')?.detail).toContain(
      'not available',
    );
  });

  it('SHORT is the exact mirror (breakdown below ORL)', () => {
    const long = run(orbInput());
    const short = run(mirrorInput(orbInput()), 'SELL');

    expect(short.results.map((r) => [r.id, r.passed])).toEqual(
      long.results.map((r) => [r.id, r.passed]),
    );
    expect(short.candidate).toEqual({
      setup: 'ORB',
      side: 'SELL',
      entryType: 'STOP',
      entry: 2_000 - 503.25,
      structureStop: 2_000 - 501.6,
      validCandles: 2,
    });
  });
});

describe('Setup B: level breakout (B1-B7)', () => {
  const run = (
    input: EvaluationInput,
    options: {
      side?: 'BUY' | 'SELL';
      lunch?: boolean;
      config?: typeof rules;
    } = {},
  ) =>
    evaluateBreakout(
      contextFrom(input),
      options.side ?? 'BUY',
      { lunch: options.lunch ?? false },
      options.config,
    );

  it('fires in RETEST mode with a LIMIT at L + 0.1 ATR5, valid 3 candles, stop L - 0.5 ATR5', () => {
    const evaluation = run(breakoutInput());

    expect(evaluation.candidate).toEqual({
      setup: 'LEVEL_BREAKOUT',
      side: 'BUY',
      entryType: 'LIMIT',
      entry: 506.1, // 505.80 + 0.30
      structureStop: 505.8,
      stopBuffer: 1.5,
      validCandles: 3,
    });
  });

  it('BREAK mode places a buy-stop at the breakout candle high + 1 tick', () => {
    const config = { ...rules, breakout: { ...rules.breakout, mode: 'BREAK' } };

    expect(run(breakoutInput(), { config }).candidate).toMatchObject({
      entryType: 'STOP',
      entry: 506.85,
      validCandles: 2,
    });
  });

  it.each([
    [
      'B1 bias',
      (i: EvaluationInput) => ({ ...i, bias: 'SHORT' as const }),
      'B1',
    ],
    [
      'B2 no level above the open',
      (i: EvaluationInput) => ({
        ...i,
        levels: { ...requireLevels(i), pdh: 500, r1: 501, swingHighs: [] },
      }),
      'B2',
    ],
    [
      'B4 close not beyond L + 0.1 ATR5',
      (i: EvaluationInput) => withCandle(i, { close: 506.1 }),
      'B4',
    ],
    [
      'B5 volume 1.79',
      (i: EvaluationInput) => withCandle(i, { volRatio: 1.79 }),
      'B5',
    ],
    [
      'B6 body 49%',
      (i: EvaluationInput) => withCandle(i, { candleBodyPct: 0.49 }),
      'B6',
    ],
    [
      'B7 below VWAP',
      (i: EvaluationInput) => withCandle(i, { vwap: 507 }),
      'B7',
    ],
    [
      'B7 EMA9 below EMA20',
      (i: EvaluationInput) => withCandle(i, { ema9: 502 }),
      'B7',
    ],
  ])('%s fails exactly that rule', (_name, mutate, id) => {
    const evaluation = run(mutate(breakoutInput()));

    expect(passed(evaluation, id)).toBe(false);
    expect(evaluation.candidate).toBeUndefined();
  });

  it('B5 uses the time-of-day ratio when switched on', () => {
    const input = withCandle(breakoutInput(), {
      volRatio: 1.2,
      volRatioTod: 2.1,
      volTodSessions: 10,
    });
    expect(passed(run(input), 'B5')).toBe(false);
    expect(passed(run(input, { config: timeOfDay }), 'B5')).toBe(true);
  });

  it('boundaries are inclusive for B5 (1.8) and B6 (50%), strict for B4', () => {
    expect(
      passed(run(withCandle(breakoutInput(), { volRatio: 1.8 })), 'B5'),
    ).toBe(true);
    expect(
      passed(run(withCandle(breakoutInput(), { candleBodyPct: 0.5 })), 'B6'),
    ).toBe(true);
    expect(
      passed(run(withCandle(breakoutInput(), { close: 506.15 })), 'B4'),
    ).toBe(true);
  });

  it.each([
    ['never approached the level', { high: 504.0, close: 503.5 }, false],
    ['approached within 0.1 ATR5 (boundary)', { high: 505.5 }, true],
    ['just short of the tolerance', { high: 505.45 }, false],
    [
      'already closed above the level earlier',
      { high: 506.0, close: 506.0 },
      false,
    ],
  ])('B3: %s', (_name, change, expected) => {
    const input = breakoutInput();
    const earlier = { ...input.window[0], ...change };

    const evaluation = run({ ...input, window: [earlier, input.snapshot] });

    expect(passed(evaluation, 'B3')).toBe(expected);
  });

  it.each([
    ['before 09:45', '09:40', false],
    ['at 09:45', '09:45', true],
    ['at 14:30', '14:30', true],
    ['after 14:30', '14:35', false],
  ])('time window: %s', (_name, end, eligible) => {
    const input = breakoutInput();
    const candle = { ...input.snapshot, ts: istAt(`${end}:00`) };

    const evaluation = run({
      ...input,
      snapshot: candle,
      window: [input.window[0], candle],
    });

    expect(passed(evaluation, 'B_WINDOW')).toBe(eligible);
  });

  it('G5: no breakouts in the lunch window', () => {
    const evaluation = run(breakoutInput(), { lunch: true });

    expect(evaluation.eligible).toBe(false);
    expect(passed(evaluation, 'B_LUNCH')).toBe(false);
  });

  it('uses daily swing highs and R1 as key levels, picking the nearest above the open', () => {
    const base = breakoutInput();
    const input = {
      ...base,
      levels: {
        ...requireLevels(base),
        pdh: 520,
        r1: 530,
        swingHighs: [505.8, 540],
      },
    };

    expect(run(input).results.find((r) => r.id === 'B2')?.detail).toContain(
      '505.8',
    );
  });

  it('SHORT is the exact mirror (breakdown through PDL/S1/swing low)', () => {
    const long = run(breakoutInput());
    const short = evaluateBreakout(
      contextFrom(mirrorInput(breakoutInput())),
      'SELL',
      {
        lunch: false,
      },
    );

    expect(short.results.map((r) => [r.id, r.passed])).toEqual(
      long.results.map((r) => [r.id, r.passed]),
    );
    expect(short.candidate).toMatchObject({
      side: 'SELL',
      entryType: 'LIMIT',
      entry: 2_000 - 506.1,
      structureStop: 2_000 - 505.8,
    });
  });
});

describe('Setup C: VWAP/EMA pullback (C1-C7)', () => {
  const run = (input: EvaluationInput, side: 'BUY' | 'SELL' = 'BUY') =>
    evaluatePullback(contextFrom(input), side);
  const base = () => exampleOneInput();

  /** Rebuilds the 12-candle window with `edit(candle, index)`. */
  function edited(
    edit: (c: IndicatorSnapshot, i: number) => Partial<IndicatorSnapshot>,
  ): EvaluationInput {
    const input = base();
    const window = input.window.map((c, i) => ({ ...c, ...edit(c, i) }));
    return { ...input, window, snapshot: window[window.length - 1] };
  }

  it('fires on Example 1 with buy-stop at trigger high + 1 tick and stop at the pullback low', () => {
    expect(run(base()).candidate).toEqual({
      setup: 'VWAP_PULLBACK',
      side: 'BUY',
      entryType: 'STOP',
      entry: 500.65,
      structureStop: 498,
      validCandles: 1,
    });
  });

  it.each([
    ['C1 bias', { ...base(), bias: 'SHORT' as const }, 'C1'],
    [
      'C1 trend broke 3 candles ago',
      edited((_, i) => (i === 8 ? { ema9: 497 } : {})),
      'C1_TREND',
    ],
    [
      'C3 pullback too shallow',
      edited((c, i) =>
        i >= 5 && i <= 10 ? { low: Math.max(c.low, 500) } : {},
      ),
      'C3',
    ],
    [
      'C3 pullback too deep',
      edited((_, i) => (i === 8 ? { low: 497.2 } : {})),
      'C3',
    ],
    [
      'C4 pullback volume not weak',
      edited((_, i) => (i >= 5 && i <= 10 ? { volRatio: 1.0 } : {})),
      'C4',
    ],
    [
      'C5 close below VWAP - 0.3 ATR5',
      edited((_, i) => (i === 9 ? { close: 497.2 } : {})),
      'C5',
    ],
    [
      'C6 not above previous high',
      edited((_, i) => (i === 11 ? { close: 499.9 } : {})),
      'C6',
    ],
    [
      'C6 red candle',
      edited((_, i) => (i === 11 ? { open: 501, close: 500.4 } : {})),
      'C6',
    ],
    [
      'C6 weak volume',
      edited((_, i) => (i === 11 ? { volRatio: 1.19 } : {})),
      'C6',
    ],
    [
      'C7 RSI 39.99',
      edited((_, i) => (i === 11 ? { rsi14: 39.99 } : {})),
      'C7',
    ],
    [
      'C7 RSI 65.01',
      edited((_, i) => (i === 11 ? { rsi14: 65.01 } : {})),
      'C7',
    ],
  ])('%s fails exactly that rule', (_name, input, id) => {
    const evaluation = run(input);

    expect(passed(evaluation, id)).toBe(false);
    expect(evaluation.candidate).toBeUndefined();
  });

  it.each([
    [
      'C3 lower zone edge',
      edited((_, i) => (i === 8 ? { low: 497.3 } : {})),
      'C3',
    ],
    [
      'C5 close exactly at VWAP - 0.3 ATR5',
      edited((_, i) => (i === 9 ? { close: 497.3 } : {})),
      'C5',
    ],
    [
      'C6 close just above prev high',
      edited((_, i) => (i === 11 ? { close: 499.95 } : {})),
      'C6',
    ],
    ['C7 RSI 40', edited((_, i) => (i === 11 ? { rsi14: 40 } : {})), 'C7'],
    ['C7 RSI 65', edited((_, i) => (i === 11 ? { rsi14: 65 } : {})), 'C7'],
  ])('boundary %s passes', (_name, input, id) => {
    expect(passed(run(input), id)).toBe(true);
  });

  it('C1 needs a full 6-candle trend', () => {
    const input = base();
    const window = input.window.slice(-5);

    expect(passed(run({ ...input, window }), 'C1_TREND')).toBe(false);
  });

  it('C2 fails when an earlier part of the day was higher than the whole window', () => {
    const input = base();
    const earlier = input.window.slice(0, 2).map((c, i) => ({
      ...c,
      high: 510,
      ts: new Date(c.ts.getTime() - (2 - i) * 12 * 5 * 60_000),
    }));

    const evaluation = run({ ...input, window: [...earlier, ...input.window] });

    expect(passed(evaluation, 'C2')).toBe(false);
  });

  it('C6 says which of its three parts failed', () => {
    const red = run(
      edited((_, i) => (i === 11 ? { open: 501, close: 500.4 } : {})),
    );
    expect(detailOf(red, 'C6')).toMatch(
      /^candle green: FAIL; close 500\.4 above previous high [\d.]+: (ok|FAIL); volume ratio/,
    );
    const notPast = run(edited((_, i) => (i === 11 ? { close: 499.9 } : {})));
    expect(detailOf(notPast, 'C6')).toMatch(
      /above previous high [\d.]+: FAIL; volume ratio [\d.]+ >= 1\.2: ok/,
    );
    const quiet = run(edited((_, i) => (i === 11 ? { volRatio: 1.19 } : {})));
    expect(detailOf(quiet, 'C6')).toMatch(
      /^candle green: ok; .*: ok; volume ratio 1\.19 >= 1\.2: FAIL \[/,
    );
  });

  it('C4 and C6 use the time-of-day ratio when switched on', () => {
    const input = edited((_, i) =>
      i === 11 ? { volRatio: 0.8, volRatioTod: 1.4, volTodSessions: 10 } : {},
    );
    expect(passed(run(input), 'C6')).toBe(false);
    const evaluation = evaluatePullback(contextFrom(input), 'BUY', timeOfDay);
    expect(passed(evaluation, 'C6')).toBe(true);
    // Pullback candles without a baseline fall back to rolling: C4 unchanged.
    expect(passed(evaluation, 'C4')).toBe(passed(run(input), 'C4'));
  });

  it('C3 needs at least two pullback candles', () => {
    const evaluation = run(edited((_, i) => (i === 10 ? { high: 503 } : {})));

    expect(passed(evaluation, 'C3')).toBe(false);
    expect(evaluation.results.find((r) => r.id === 'C3')?.detail).toContain(
      'need 2',
    );
  });

  it.each([
    ['at 09:40', '09:40', false],
    ['at 09:45', '09:45', true],
    ['at 14:30', '14:30', true],
    ['at 14:35', '14:35', false],
    ['in the lunch window', '12:30', true],
  ])('time window %s', (_name, end, eligible) => {
    const input = base();
    const candle = { ...input.snapshot, ts: istAt(`${end}:00`) };

    const evaluation = run({
      ...input,
      snapshot: candle,
      window: [...input.window.slice(0, -1), candle],
    });

    expect(passed(evaluation, 'C_WINDOW')).toBe(eligible);
  });

  it('SHORT is the exact mirror', () => {
    const long = run(base());
    const short = run(mirrorInput(base()), 'SELL');

    expect(short.results.map((r) => [r.id, r.passed])).toEqual(
      long.results.map((r) => [r.id, r.passed]),
    );
    expect(short.candidate).toEqual({
      setup: 'VWAP_PULLBACK',
      side: 'SELL',
      entryType: 'STOP',
      entry: 2_000 - 500.65,
      structureStop: 2_000 - 498,
      validCandles: 1,
    });
  });
});
