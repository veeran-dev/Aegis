import {
  breakoutInput,
  exampleOneInput,
  istAt,
  levels,
  snapshot5m,
} from '../../../test/factories/signals';
import { riskConfig } from '../../config/risk';
import { rules, type RulesConfig } from '../../config/rules';
import { hasFixedExits } from '../../shared/exitPlan';
import { directionOf } from '../../shared/direction';
import { ratesFor } from '../../shared/charges';
import { minimumMove } from '../../shared/tradeCost';
import { evaluateStock, type EvaluationInput } from '../evaluate';
import {
  computeBigStop,
  computeLevelTarget,
  latestSwing,
  setupView,
  timeEntry,
} from './biggerMove';
import { levelsAhead } from '../../shared/levelsAhead';
import { ContextBuilder } from '../contextBuilder';
import type { IndicatorSnapshot } from '../../types/indicators';

const on = (overrides: Partial<RulesConfig> = {}): RulesConfig => ({
  ...rules,
  ...overrides,
  biggerMoves: { ...rules.biggerMoves, enabled: true },
});
const LONG = directionOf('BUY');
const SHORT = directionOf('SELL');
const AT = istAt('11:00:00');

/** 15m candles from 09:15 with these lows. */
const fromLows = (lows: number[], height = 5) =>
  lows.map((low, i) =>
    snapshot5m('09:30', {
      timeframe: '15m',
      ts: new Date(istAt('09:30:00').getTime() + i * 15 * 60_000),
      low,
      high: low + height,
    }),
  );

const leastPct =
  minimumMove(ratesFor('2026-12-17')).stopPct * rules.biggerMoves.minStopMargin;

/** Levels where only the given ones are in reach. */
const only = (overrides: Parameters<typeof levels>[0] = {}) =>
  levels({
    pivot: 500,
    r1: 500,
    r2: 500,
    s1: 500,
    s2: 500,
    pdh: 500,
    pdl: 500,
    swingHighs: [],
    swingLows: [],
    ...overrides,
  });

describe('setupView', () => {
  const five = snapshot5m('11:05');
  const at = (time: string, o: Partial<IndicatorSnapshot> = {}) =>
    snapshot5m(time, { timeframe: '15m', ...o });

  it('is the 5m candle when the rule is off', () => {
    expect(setupView(five, [five], undefined, rules)).toEqual({
      candle: five,
      window: [five],
    });
  });

  it('is the last 15m candle that closed before the 5m candle', () => {
    const view = setupView(five, [five], [at('10:45'), at('11:00')], on());
    expect(view?.candle.ts).toEqual(istAt('11:00:00'));
    expect(view?.window).toHaveLength(2);
    // The 5m candle that closes with a 15m candle still times the one before.
    const both = snapshot5m('11:00');
    expect(
      setupView(both, [both], [at('10:45'), at('11:00')], on())?.candle.ts,
    ).toEqual(istAt('10:45:00'));
  });

  it('needs a clean 15m candle at most 15 minutes old', () => {
    expect(setupView(five, [five], undefined, on())).toBeUndefined();
    expect(setupView(five, [five], [at('10:45')], on())).toBeUndefined();
    expect(
      setupView(five, [five], [at('11:00', { dirty: true })], on()),
    ).toBeUndefined();
  });
});

describe('longerWindowFor', () => {
  it('gives today’s 15m candles up to the given time', () => {
    const asked: string[] = [];
    const candles = [
      snapshot5m('15:30', { ts: istAt('15:30:00', '2026-12-16') }),
      snapshot5m('10:45'),
      snapshot5m('11:00'),
      snapshot5m('11:15'),
    ];
    const contexts = new ContextBuilder(
      {
        getHistory: (_symbol, timeframe) => {
          asked.push(timeframe);
          return candles;
        },
      },
      { effectiveScore: () => 0 },
      { tickSize: () => 0.05 },
      100,
    );
    expect(contexts.longerWindowFor('NSE:TCS', AT)).toEqual([
      candles[1],
      candles[2],
    ]);
    expect(asked).toEqual(['15m']);
  });
});

describe('timeEntry', () => {
  const candidate = {
    setup: 'LEVEL_BREAKOUT' as const,
    side: 'BUY' as const,
    entryType: 'LIMIT' as const,
    entry: 499,
    structureStop: 498,
    validCandles: 1,
  };
  const setup = snapshot5m('11:00', { close: 500 });
  const time = (open: number, close: number) =>
    timeEntry(
      LONG,
      candidate,
      setup,
      snapshot5m('11:05', { open, close, high: 501, low: 499 }),
      0.05,
      on(),
    );

  it('orders one tick beyond a rising 5m candle', () => {
    const timed = time(500, 500.5);
    expect(timed.result).toMatchObject({ id: 'BIG_ENTRY', passed: true });
    expect(timed.candidate).toMatchObject({
      entryType: 'STOP',
      entry: 501.05,
      structureStop: 498,
      validCandles: 3,
    });
  });

  it('waits on a falling candle and on a close not above the setup', () => {
    expect(time(501, 500.5).result.passed).toBe(false);
    expect(time(499.5, 500).result.passed).toBe(false);
  });
});

describe('latestSwing', () => {
  it('is the latest 15-minute low with a higher low on both sides', () => {
    expect(latestSwing(LONG, fromLows([490, 485, 492, 488, 495]), [])).toBe(
      488,
    );
  });

  it('is today’s low when there is no swing', () => {
    const today = [snapshot5m('09:20', { low: 487 })];
    expect(latestSwing(LONG, fromLows([490, 491, 492]), today)).toBe(487);
  });

  it('mirrors for a sell', () => {
    // Highs 495, 500, 493.
    expect(latestSwing(SHORT, fromLows([490, 495, 488]), [])).toBe(500);
  });
});

describe('levelsAhead', () => {
  const l = only({ pivot: 500, pdh: 506, pdl: 496, r1: 504, r2: 510 });

  it('lists R1, R2, R3 in order for a buy and S1, S2, S3 for a sell', () => {
    // R3 = 506 + 2 x (500 - 496); S3 = 496 - 2 x (506 - 500)
    expect(levelsAhead(LONG, 501, l).map((x) => [x.name, x.price])).toEqual([
      ['R1', 504],
      ["previous day's high", 506],
      ['R2', 510],
      ['R3', 514],
    ]);
    const down = { ...l, s1: 494, s2: 490 };
    expect(levelsAhead(SHORT, 495, down).map((x) => x.name)).toEqual([
      'S1',
      'S2',
      'S3',
    ]);
  });

  it('counts a level within 0.1% as reached', () => {
    const near = only({ r1: 500.5 });
    expect(levelsAhead(LONG, 500, near)[0]?.name).toBe('R1');
    expect(levelsAhead(LONG, 500.1, near)).toEqual([]);
  });
});

describe('computeBigStop', () => {
  const stopFor = (swingLow: number, structure = 499) =>
    computeBigStop(
      LONG,
      500,
      structure,
      fromLows([swingLow + 2, swingLow, swingLow + 3]),
      [],
      AT,
      0.05,
      on(),
    );

  it('sits just beyond the swing', () => {
    const stop = stopFor(495);
    expect(stop).toMatchObject({ ok: true, stop: 494.75 });
    expect(stop.ok && stop.risk).toBeCloseTo(5.25, 6);
  });

  it('is moved out when the swing is closer than the charges allow', () => {
    const stop = stopFor(499);
    expect(stop.ok && (stop.risk / 500) * 100).toBeCloseTo(leastPct, 1);
    expect(stop.results.at(-1)?.detail).toContain('cover the charges');
  });

  it('uses the setup’s own level when that is further away', () => {
    expect(stopFor(499, 495)).toMatchObject({ ok: true, stop: 494.75 });
  });

  it('accepts the widest stop of the risk limits and skips beyond it', () => {
    const widest = 500 * (1 - riskConfig.maxStopDistancePct);
    const at = (stop: number) => stopFor(stop / (1 - 0.0005));
    expect(at(widest).ok).toBe(true);
    const beyond = at(widest - 0.1);
    expect(beyond.ok).toBe(false);
    expect(beyond.results.at(-1)).toMatchObject({
      id: 'BIG_STOP',
      passed: false,
    });
  });
});

describe('computeLevelTarget', () => {
  const passed = (t: { results: Array<{ passed: boolean }> }) =>
    t.results.every((r) => r.passed);
  const window = [snapshot5m('09:20', { high: 501, low: 498 })];
  const target = (
    l: ReturnType<typeof levels>,
    risk = 4,
    dir = LONG,
    w = window,
  ) =>
    computeLevelTarget(
      dir,
      500,
      { stop: 500 - dir.sign * risk, risk },
      l,
      w,
      AT,
      0.05,
      on(),
    );

  it('puts one target just before R1 when R1 is worth the stop', () => {
    const t = target(only({ r1: 510, r2: 515, atrDaily: 40 }));
    expect(t).toMatchObject({ t1: 509.6, t2: 509.6 });
    expect(t.results[0].detail).toContain('just before the R1 510');
  });

  it('goes on to R2 when R1 is too close, and names R1', () => {
    const t = target(only({ r1: 505, r2: 515, atrDaily: 40 }));
    expect(t.t2).toBe(514.6);
    expect(t.results[0].detail).toContain('nearer levels: R1 505');
  });

  it('stops where the usual daily move ends', () => {
    // 498 + 15 = 513
    expect(target(only({ r1: 530, atrDaily: 15 })).t2).toBe(513);
  });

  it('needs twice the stop: passes at it, skips under it', () => {
    const usual = (atrDaily: number) => target(only({ r1: 530, atrDaily }));
    expect(passed(usual(10))).toBe(true); // 508 = 2R
    expect(passed(usual(9.9))).toBe(false);
    expect(usual(9.9).results.map((r) => r.id)).toEqual(['BIG_TARGET']);
    expect(passed(usual(1))).toBe(false);
  });

  it('skips a stop too close for the charges', () => {
    const t = target(only({ r1: 530, atrDaily: 40 }), 2);
    expect(passed(t)).toBe(false);
    expect(t.results.at(-1)?.id).toBe('BIG_COST');
  });

  it('accepts the closest stop for targets up to 8% away, long and short', () => {
    const risk = Math.ceil((leastPct / 100) * 500 * 20) / 20;
    for (const dir of [LONG, SHORT]) {
      for (const atrDaily of [12, 25, 40]) {
        const l = only({ atrDaily });
        const w = [snapshot5m('09:20', { high: 500, low: 500 })];
        expect(passed(target(l, risk, dir, w))).toBe(true);
      }
    }
  });
});

/** A 5m fixture read as 15m candles, plus the 5m candle that times the entry. */
const timed = (
  base: EvaluationInput,
  l: ReturnType<typeof levels>,
  rising = true,
): EvaluationInput => {
  const setup = base.snapshot;
  const five: IndicatorSnapshot = {
    ...setup,
    ts: new Date(setup.ts.getTime() + 5 * 60_000),
    open: setup.close,
    close: setup.close + (rising ? 0.2 : -0.2),
    high: setup.close + 0.4,
    low: setup.close - 0.4,
  };
  return {
    ...base,
    levels: l,
    longerWindow: base.window.map((c) => ({ ...c, timeframe: '15m' })),
    snapshot: five,
    window: [...base.window, five],
  };
};

describe('biggerMoves in the rule set', () => {
  const roomy = only({ r1: 512, r2: 530, atrDaily: 25 });

  it('is off by default: the 1.5 x ATR5 cap and both targets stay', () => {
    expect(rules.biggerMoves.enabled).toBe(false);
    const { signal, evaluation } = evaluateStock(exampleOneInput());
    expect(signal).toMatchObject({ stopLoss: 497.7, t1: 503.6, t2: 505.5 });
    expect(evaluation.results.some((r) => r.id.startsWith('BIG_'))).toBe(false);
  });

  it('turns a 15m setup into a trade the charges limit accepts', () => {
    const { signal } = evaluateStock(timed(exampleOneInput(), roomy), on());
    expect(signal).toBeDefined();
    if (!signal) return;
    expect((signal.riskPerShare / signal.entry) * 100).toBeGreaterThanOrEqual(
      minimumMove(ratesFor('2026-12-17')).stopPct,
    );
    expect(signal.entryType).toBe('STOP');
    expect(signal.t1).toBe(signal.t2);
    expect(
      (signal.t2 - signal.entry) / signal.riskPerShare,
    ).toBeGreaterThanOrEqual(2);
    const ids = signal.rules.map((r) => r.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        'BIG_ENTRY',
        'BIG_STOP',
        'BIG_TARGET',
        'BIG_COST',
      ]),
    );
    expect(ids).not.toContain('S4');
  });

  it.each(['SHADOW', 'ON'] as const)(
    'skips without a 15m candle, a 5m entry candle or room (scoring %s)',
    (mode) => {
      const config = on({ scoring: { ...rules.scoring, mode } });
      const reason = (input: EvaluationInput) =>
        evaluateStock(input, config).evaluation.reason;
      const base = exampleOneInput();
      expect(reason(base)).toBe('no usable 15m candle');
      expect(reason(timed(base, roomy, false))).toBe(
        'waiting for the 5m entry candle',
      );
      expect(reason(timed(base, only({ atrDaily: 1 })))).toBe(
        'target rejected: BIG_TARGET',
      );
    },
  );

  it('works with scoring on', () => {
    const config = on({ scoring: { ...rules.scoring, mode: 'ON' } });
    const input = timed(
      breakoutInput(),
      only({ r1: 505.8, r2: 540, pdh: 505.8, atrDaily: 30 }),
    );
    const { signal } = evaluateStock(input, config);
    expect(signal).toMatchObject({
      setup: 'LEVEL_BREAKOUT',
      entryType: 'STOP',
    });
    expect(signal?.t1).toBe(signal?.t2);
  });
});

describe('hasFixedExits', () => {
  it('is true for a single target and for practice trades only', () => {
    expect(hasFixedExits({ setup: 'ORB', t1: 510, t2: 510 })).toBe(true);
    expect(hasFixedExits({ setup: 'PRACTICE_ORB', t1: 505, t2: 510 })).toBe(
      true,
    );
    expect(hasFixedExits({ setup: 'ORB', t1: 505, t2: 510 })).toBe(false);
  });
});
