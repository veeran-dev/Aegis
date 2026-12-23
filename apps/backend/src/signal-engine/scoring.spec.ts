import {
  breakoutInput,
  exampleOneInput,
  mirrorInput,
  orbInput,
  requireLevels,
} from '../../test/factories/signals';
import { rules, type RulesConfig } from '../config/rules';
import type { RuleResult } from '../types/signal';
import { evaluateStock, type EvaluationInput } from './evaluate';
import { SCORED_RULES, scorePenalties, soften } from './scoring';

const withMode = (
  mode: 'OFF' | 'SHADOW' | 'ON',
  changes: Partial<RulesConfig['scoring']> = {},
): RulesConfig => ({
  ...rules,
  scoring: { ...rules.scoring, ...changes, mode },
});
const ON = withMode('ON');
const OFF = withMode('OFF');

const failed = (id: string): RuleResult => ({
  id,
  passed: false,
  required: true,
  detail: '',
});
const scoreOf = (...ids: string[]) =>
  scorePenalties(soften(ids.map(failed), ON), ON);

/** The same input with fields of the evaluated candle changed. */
const withCandle = (
  input: EvaluationInput,
  fields: Partial<EvaluationInput['snapshot']>,
): EvaluationInput => {
  const snapshot = { ...input.snapshot, ...fields };
  return {
    ...input,
    snapshot,
    window: [...input.window.slice(0, -1), snapshot],
  };
};
const rowsOf = (results: readonly RuleResult[], id: string) =>
  results.filter((r) => r.id === id);

describe('scorePenalties', () => {
  it('no warning signs: 0 points, full size', () => {
    expect(scorePenalties([], ON)).toMatchObject({
      total: 0,
      passed: true,
      sizeMultiplier: 1,
    });
  });

  it('counts one weak trend once: the trend group is capped', () => {
    const s = scoreOf('REGIME_FIT', 'A1', 'A5');
    expect(s.total).toBe(rules.scoring.trendCap);
    expect(s.breakdown).toContain('capped');
    expect(s.passed).toBe(true);
  });

  it('caps every capped group and adds different groups together', () => {
    expect(scoreOf('A4', 'C4', 'B5').total).toBe(rules.scoring.volumeCap);
    expect(scoreOf('A6', 'F1', 'F3').total).toBe(rules.scoring.extendedCap);
    expect(scoreOf('A4', 'A_DAYTYPE').total).toBe(25);
  });

  it('boundaries: half size from halfSizeFrom, skip at skipAt', () => {
    const at = (total: number) =>
      scorePenalties([{ ...failed('B6'), penalty: total }], ON);
    expect(at(19)).toMatchObject({ passed: true, sizeMultiplier: 1 });
    expect(at(20)).toMatchObject({ passed: true, sizeMultiplier: 0.5 });
    expect(at(39)).toMatchObject({ passed: true, sizeMultiplier: 0.5 });
    expect(at(40).passed).toBe(false);
  });
});

describe('soften', () => {
  it('leaves results alone unless scoring is on', () => {
    const results = [failed('A4')];
    expect(soften(results, OFF)).toBe(results);
    expect(soften(results, withMode('SHADOW'))).toBe(results);
  });

  it('never softens a safety, defining-event, stop or room rule', () => {
    for (const id of [
      ...['G1', 'G2', 'G3', 'G4', 'G6', 'G7', 'G8', 'R1', 'BIAS'],
      ...['A_WINDOW', 'A_GAP', 'A2', 'A3', 'B_WINDOW', 'B_LUNCH'],
      ...['B2', 'B3', 'B4', 'C_WINDOW', 'C1_TREND', 'C2', 'C3', 'C5', 'C6'],
      ...['F2', 'F4', 'F6', 'F7', 'F8', 'S1', 'S2', 'S4'],
    ]) {
      expect(SCORED_RULES[id]).toBeUndefined();
      expect(soften([failed(id)], ON)[0]).toEqual(failed(id));
    }
  });
});

describe('evaluateStock with scoring ON', () => {
  it.each([
    ['ORB', orbInput()],
    ['LEVEL_BREAKOUT', breakoutInput()],
    ['VWAP_PULLBACK', exampleOneInput()],
  ])('a clean %s trades exactly as under the live rules', (setup, input) => {
    const live = evaluateStock(input, OFF).signal;
    const scored = evaluateStock(input, ON).signal;
    expect(live?.setup).toBe(setup);
    expect(scored).toMatchObject({
      setup,
      side: live?.side,
      entry: live?.entry,
      stopLoss: live?.stopLoss,
      t1: live?.t1,
      t2: live?.t2,
      sizeMultiplier: 1,
      rulesVersion: 'v1+scoring',
    });
  });

  it('one small weakness (low volume) still trades at full size', () => {
    const input = withCandle(orbInput(), { volRatio: 1.0 });
    expect(evaluateStock(input, OFF).signal).toBeUndefined();
    const { signal } = evaluateStock(input, ON);
    expect(signal).toMatchObject({ setup: 'ORB', sizeMultiplier: 1 });
    expect(signal?.rules.find((r) => r.id === 'SCORE')).toMatchObject({
      passed: true,
      penalty: 15,
      detail: expect.stringContaining('volume 15 (low volume 15)'),
    });
  });

  it('very low volume costs more: borderline, half size', () => {
    // Asks for 1.5: 0.75 is the boundary (not very low), 0.74 is below it.
    const at = (volRatio: number) =>
      evaluateStock(withCandle(orbInput(), { volRatio }), ON).signal;
    expect(at(0.75)?.sizeMultiplier).toBe(1);
    expect(at(0.74)?.sizeMultiplier).toBe(0.5);
  });

  it('candidate A: sideways Nifty and low volume, 30 points, half size', () => {
    const { signal } = evaluateStock(
      withCandle(orbInput({ regime: 'SIDEWAYS' }), { volRatio: 0.9 }),
      ON,
    );
    expect(signal?.sizeMultiplier).toBe(0.5);
    expect(signal?.rules.find((r) => r.id === 'SCORE')?.penalty).toBe(30);
  });

  it('candidate B: weaknesses in several groups, skipped with a breakdown', () => {
    const base = orbInput({ regime: 'SIDEWAYS', bias: 'NONE' });
    const { signal, evaluation } = evaluateStock(
      withCandle(
        {
          ...base,
          levels: { ...requireLevels(base), dayType: 'RANGE_LIKELY' },
        },
        { volRatio: 0.9 },
      ),
      ON,
    );
    expect(signal).toBeUndefined();
    expect(evaluation).toMatchObject({
      outcome: 'SKIPPED',
      layer: 4,
      reason: 'too many warning signs',
    });
    const [score] = rowsOf(evaluation.results, 'SCORE');
    // trend 25 (15 + 15 capped) + volume 15 + day type 10
    expect(score).toMatchObject({ passed: false, penalty: 50 });
    expect(score.detail).toContain('capped');
  });

  it('a sideways day never trades above the sideways size', () => {
    const { signal } = evaluateStock(orbInput({ regime: 'SIDEWAYS' }), ON);
    expect(signal?.rules.find((r) => r.id === 'SCORE')?.penalty).toBe(15);
    expect(signal?.sizeMultiplier).toBe(rules.regime.sidewaysSizeMult);
  });

  it('never trades against the Nifty trend or the stock direction', () => {
    for (const input of [
      orbInput({ regime: 'TREND_DOWN' }),
      orbInput({ regime: 'TREND_DOWN', bias: 'NONE' }),
      orbInput({ regime: 'SIDEWAYS', bias: 'SHORT' }),
    ]) {
      expect(evaluateStock(input, ON).signal).toBeUndefined();
    }
  });

  it('keeps the hard rules hard', () => {
    const base = orbInput();
    const gates = (g: Partial<EvaluationInput['gates']>) => ({
      ...base,
      gates: { ...base.gates, ...g },
    });
    const blocked: Array<[string, EvaluationInput]> = [
      ['kill switch', gates({ killSwitch: true })],
      ['feed', gates({ feed: undefined })],
      ['trade limit', gates({ tradesToday: 5 })],
      ['shock pause', gates({ niftyShockActive: true })],
      ['no break', withCandle(base, { close: 501.9 })],
      ['news against', { ...base, newsScore: -0.3 }],
      ['stop-out cooldown', { ...base, candlesSinceStopOut: 1 }],
      [
        'sector already held',
        { ...base, sector: 'IT', openSectors: new Set(['IT']) },
      ],
      [
        'no room to the next level',
        { ...base, levels: { ...requireLevels(base), zones: [488, 506] } },
      ],
      ['stop too wide', withCandle(base, { atr14: 1 })],
    ];
    for (const [why, input] of blocked) {
      expect([why, evaluateStock(input, ON).signal]).toEqual([why, undefined]);
    }
  });

  it('scores the pullback trigger volume, but the trigger candle is required', () => {
    const quiet = withCandle(exampleOneInput(), { volRatio: 1.0 });
    expect(evaluateStock(quiet, OFF).signal).toBeUndefined();
    const { signal } = evaluateStock(quiet, ON);
    expect(signal?.setup).toBe('VWAP_PULLBACK');
    expect(signal?.rules.find((r) => r.id === 'C6_VOL')?.penalty).toBe(15);

    const red = withCandle(exampleOneInput(), { close: 498.95 });
    expect(evaluateStock(red, ON).signal).toBeUndefined();
  });

  it('prefers a setup whose stop covers its charges over a cleaner one that cannot', () => {
    // 10:00: a level breakout (stop near the level) and an ORB (stop under
    // the candle's low) both fire.
    const both = (low: number) => {
      const base = breakoutInput();
      const window = base.window.map((c) => ({
        ...c,
        low,
        atr14: 4,
        ts: new Date(c.ts.getTime() - 90 * 60_000),
      }));
      return evaluateStock(
        {
          ...base,
          window,
          snapshot: window[window.length - 1],
          levels: {
            ...requireLevels(base),
            orh: 502.5,
            orl: 499,
            orSize: 3.5,
            atrDaily: 20,
            gapPct: 0.5,
            zones: [480, 505.8, 530, 540],
          },
        },
        ON,
      );
    };
    const wide = both(502.5);
    expect(rowsOf(wide.evaluation.results, 'SCORE')).toHaveLength(2);
    expect(wide.signal?.setup).toBe('ORB');

    // Neither covers its charges: the cleanest still reaches the risk manager.
    expect(both(504.6).signal?.setup).toBe('LEVEL_BREAKOUT');
  });

  it('is symmetric for shorts and deterministic', () => {
    const input = withCandle(orbInput({ regime: 'SIDEWAYS', bias: 'NONE' }), {
      volRatio: 1.6,
    });
    const long = evaluateStock(input, ON);
    const short = evaluateStock(mirrorInput(input), ON);
    expect(long.signal?.side).toBe('BUY');
    expect(short.signal?.side).toBe('SELL');
    expect(short.signal?.sizeMultiplier).toBe(long.signal?.sizeMultiplier);
    expect(evaluateStock(input, ON)).toEqual(long);
  });
});

describe('scoring in SHADOW mode (live)', () => {
  const inputs: EvaluationInput[] = [];
  for (const base of [orbInput(), breakoutInput(), exampleOneInput()]) {
    for (const regime of ['TREND_UP', 'TREND_DOWN', 'SIDEWAYS'] as const) {
      for (const bias of ['LONG', 'SHORT', 'NONE'] as const) {
        for (const volRatio of [0.3, 1.0, 2.0]) {
          inputs.push(withCandle({ ...base, regime, bias }, { volRatio }));
        }
      }
    }
  }

  it('never changes a decision: only adds the SCORE_SHADOW row', () => {
    let shadows = 0;
    const strip = (r: ReturnType<typeof evaluateStock>) => ({
      ...r,
      evaluation: {
        ...r.evaluation,
        results: r.evaluation.results.filter((x) => x.id !== 'SCORE_SHADOW'),
      },
      ...(r.signal
        ? {
            signal: {
              ...r.signal,
              rules: r.signal.rules.filter((x) => x.id !== 'SCORE_SHADOW'),
            },
          }
        : {}),
    });
    for (const input of inputs) {
      const shadow = evaluateStock(input);
      shadows += rowsOf(shadow.evaluation.results, 'SCORE_SHADOW').length;
      expect(strip(shadow)).toEqual(evaluateStock(input, OFF));
    }
    expect(shadows).toBeGreaterThan(10);
  });

  it('records what scoring would have done, without taking a signal id', () => {
    const newId = jest.fn(() => 'sig-1');
    const input = {
      ...withCandle(orbInput(), { volRatio: 1.0 }),
      newId,
    };
    const { evaluation, signal } = evaluateStock(input);
    expect(signal).toBeUndefined();
    expect(newId).not.toHaveBeenCalled();
    expect(rowsOf(evaluation.results, 'SCORE_SHADOW')).toEqual([
      expect.objectContaining({
        passed: true,
        required: false,
        penalty: 15,
        detail: expect.stringContaining('trade at size x1'),
      }),
    ]);
  });
});
