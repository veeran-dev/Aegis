import {
  exampleOneInput,
  istAt,
  mirrorInput,
  snapshot5m,
} from '../../../test/factories/signals';
import { riskConfig } from '../../config/risk';
import { rules, type RulesConfig } from '../../config/rules';
import { ratesFor } from '../../shared/charges';
import { directionOf } from '../../shared/direction';
import { hasFixedExits } from '../../shared/exitPlan';
import { minimumMove } from '../../shared/tradeCost';
import { evaluateStock, type EvaluationInput } from '../evaluate';
import { computeAtrStop, computeAtrTarget } from './atrPlan';

const on: RulesConfig = {
  ...rules,
  atrPlan: { ...rules.atrPlan, enabled: true },
};
const LONG = directionOf('BUY');
const SHORT = directionOf('SELL');
const AT = istAt('11:00:00');
const TICK = 0.05;
/** The closest stop the plan allows on a price of 500. */
const least =
  ((minimumMove(ratesFor('2026-12-17')).stopPct * rules.atrPlan.minStopMargin) /
    100) *
  500;

const stopFor = (
  atr5: number,
  atr15: number | undefined,
  dir = LONG,
  structure = 500,
) => computeAtrStop(dir, 500, structure, { atr5, atr15 }, AT, TICK, on);

const last = (o: { results: ReadonlyArray<{ id: string; detail?: string }> }) =>
  o.results[o.results.length - 1];

describe('computeAtrStop', () => {
  it('uses the larger of the two ATR distances', () => {
    // 1.5 x 4 = 6 against 2 x 2 = 4
    expect(stopFor(2, 4)).toMatchObject({ ok: true, stop: 494, risk: 6 });
    // 2 x 3.5 = 7 against 1.5 x 4 = 6
    expect(stopFor(3.5, 4)).toMatchObject({ ok: true, stop: 493, risk: 7 });
    expect(stopFor(2, 4, SHORT)).toMatchObject({ ok: true, stop: 506 });
  });

  it('moves a stop out when the ATR alone would leave the charges too large', () => {
    // A usual 5m candle, 0.225% of the price: 2 x ATR is only 0.45%.
    const stop = stopFor(1.125, 2);
    expect(stop.ok && Math.abs(stop.risk - least) <= TICK).toBe(true);
    expect(last(stop).detail).toContain('to cover the charges');
  });

  it("is never inside the setup's own level", () => {
    expect(stopFor(2, 4, LONG, 493)).toMatchObject({ stop: 493 });
    expect(stopFor(2, 4, SHORT, 507)).toMatchObject({ stop: 507 });
  });

  it('accepts a stop at the widest the risk limits allow and refuses one tick more', () => {
    const widest = riskConfig.maxStopDistancePct * 500;
    expect(stopFor(widest / 2, 1).ok).toBe(true);
    const wide = stopFor((widest + TICK) / 2, 1);
    expect(wide.ok).toBe(false);
    expect(last(wide)).toMatchObject({ id: 'ATR_STOP', passed: false });
  });

  it.each([undefined, Number.NaN, 0])(
    'refuses without a usable 15m ATR (%s)',
    (atr15) => {
      expect(stopFor(2, atr15).ok).toBe(false);
    },
  );
});

describe('computeAtrTarget', () => {
  const target = (atr15: number, risk: number, dir = LONG) =>
    computeAtrTarget(
      dir,
      500,
      { stop: dir.back(500, risk), risk },
      atr15,
      AT,
      TICK,
      on,
    );

  it('is one target, three 15m ATRs away', () => {
    expect(target(4, 6)).toMatchObject({ t1: 512, t2: 512 });
    expect(target(4, 6, SHORT)).toMatchObject({ t1: 488, t2: 488 });
    expect(hasFixedExits(target(4, 6))).toBe(true);
    expect(target(4, 6).results.map((r) => [r.id, r.passed])).toEqual([
      ['ATR_TARGET', true],
      ['ATR_COST', true],
    ]);
  });

  it('passes at 1.5 times the stop and refuses a nearer target, never stretching it', () => {
    expect(target(2, 4).results[0].passed).toBe(true); // 6 / 4 = 1.5R
    const near = target(1.95, 4); // 5.85 / 4 = 1.46R
    expect(near.results).toMatchObject([{ id: 'ATR_TARGET', passed: false }]);
    expect(near.t2).toBeCloseTo(505.85, 6);
  });

  it('refuses when the charges do not fit the stop', () => {
    expect(last(target(4, 2))).toMatchObject({ id: 'ATR_COST', passed: false });
  });
});

describe('atrPlan in the rule set', () => {
  const input = (
    base: EvaluationInput = exampleOneInput(),
    atr15 = 4,
  ): EvaluationInput => {
    const entry = base.snapshot.close;
    return {
      ...base,
      longerWindow: [
        snapshot5m('09:30', {
          timeframe: '15m',
          ts: new Date(base.snapshot.ts.getTime() - 5 * 60_000),
          atr14: (atr15 / 500) * entry,
        }),
      ],
    };
  };
  const ids = (config: RulesConfig, i = input()) => {
    const { evaluation, signal } = evaluateStock(i, config);
    return { evaluation, signal, ids: evaluation.results.map((r) => r.id) };
  };

  it('is off by default and changes nothing then', () => {
    expect(rules.atrPlan.enabled).toBe(false);
    expect(ids(rules).ids.some((id) => id.startsWith('ATR_'))).toBe(false);
  });

  it.each([
    ['buy', exampleOneInput()],
    ['sell', mirrorInput(exampleOneInput())],
  ])('replaces the stop and target rules for a %s', (_name, base) => {
    for (const config of [
      on,
      { ...on, scoring: { ...on.scoring, mode: 'ON' as const } },
    ]) {
      const run = ids(config, input(base));
      expect(run.ids).toEqual(expect.arrayContaining(['ATR_STOP']));
      expect(run.ids).not.toContain('S4');
      expect(run.signal).toBeDefined();
      expect(run.signal?.t1).toBe(run.signal?.t2);
      expect(
        (run.signal?.riskPerShare ?? 0) / (run.signal?.entry ?? 1),
      ).toBeGreaterThan(minimumMove(ratesFor('2026-12-17')).stopPct / 100);
    }
  });

  it('skips a stock without a closed 15m candle, and a quiet one', () => {
    expect(ids(on, { ...input(), longerWindow: [] }).evaluation.reason).toBe(
      'stop rejected: ATR_STOP',
    );
    expect(ids(on, input(exampleOneInput(), 1)).evaluation.reason).toBe(
      'target rejected: ATR_TARGET',
    );
  });
});
