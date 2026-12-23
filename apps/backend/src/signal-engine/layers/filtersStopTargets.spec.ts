import { contextFrom } from '../../../test/factories/context';
import { exampleOneInput, snapshot5m } from '../../../test/factories/signals';
import { directionOf } from '../../shared/direction';
import { runFilters, type FilterInput } from './filters';
import { computeStop } from './stop';
import { computeTargets } from './targets';
import { ConfigSectors } from '../staticInputs';

const LONG = directionOf('BUY');
const SHORT = directionOf('SELL');

function filterInput(
  overrides: Partial<FilterInput> = {},
  candle = {},
): FilterInput {
  const input = exampleOneInput();
  const snapshot = { ...input.snapshot, ...candle };
  const dir = overrides.dir ?? LONG;
  const entry = overrides.entry ?? 500.65;
  const risk = overrides.risk ?? 2.95;
  return {
    ctx: contextFrom({
      ...input,
      snapshot,
      window: [...input.window.slice(0, -1), snapshot],
    }),
    dir,
    entry,
    risk,
    t2: computeTargets(
      dir,
      entry,
      risk,
      input.levels?.zones ?? [],
      snapshot.atr14,
      0.05,
    ).t2,
    sector: undefined,
    openSectors: new Set<string>(),
    candlesSinceStopOut: undefined,
    ...overrides,
  };
}

const outcome = (input: FilterInput, id: string) =>
  runFilters(input).find((r) => r.id === id);

describe('Layer 4: filters F1-F8', () => {
  it('passes the baseline and reports all eight filters', () => {
    const results = runFilters(filterInput());

    expect(results.map((r) => r.id)).toEqual([
      'F1',
      'F2',
      'F3',
      'F4',
      'F5',
      'F6',
      'F7',
      'F8',
    ]);
    expect(results.every((r) => r.passed)).toBe(true);
  });

  it.each([
    [71.99, true],
    [72, false],
  ])('F1 long: RSI %s -> passed=%s', (rsi14, expected) => {
    expect(outcome(filterInput({}, { rsi14 }), 'F1')?.passed).toBe(expected);
  });

  it.each([
    [28.01, true],
    [28, false],
  ])('F1 short: RSI %s -> passed=%s', (rsi14, expected) => {
    expect(outcome(filterInput({ dir: SHORT }, { rsi14 }), 'F1')?.passed).toBe(
      expected,
    );
  });

  it.each([
    // T2 = 505.80 - 0.1R: 1.5R at the target needs 1.6R of room (risk 3.21)
    ['target at 1.5R or more', 3.2, true],
    ['room of 1.55R, target below 1.5R', 3.32, false],
    ['room below 1.5R', 3.44, false],
  ])('F2: %s (risk %s)', (_name, risk, expected) => {
    // next level 505.80, entry 500.65 -> room 5.15
    expect(outcome(filterInput({ risk }), 'F2')?.passed).toBe(expected);
  });

  it('F2 passes when no level stands in the way, and a level inside 0.1 ATR5 is ignored', () => {
    const base = filterInput();
    const open = {
      ...base,
      ctx: { ...base.ctx, levels: { ...base.ctx.levels, zones: [488] } },
    };
    const tooClose = {
      ...base,
      ctx: { ...base.ctx, levels: { ...base.ctx.levels, zones: [488, 500.9] } },
    };

    expect(outcome(open, 'F2')?.passed).toBe(true);
    expect(outcome(tooClose, 'F2')?.passed).toBe(true); // 500.9 < entry + 0.3
  });

  it.each([
    [504.2, true],
    [504.25, false],
  ])(
    'F3: close %s vs VWAP 498.2 -> passed=%s (limit 2 x ATR5 = 6)',
    (close, expected) => {
      expect(outcome(filterInput({}, { close, high: 505 }), 'F3')?.passed).toBe(
        expected,
      );
    },
  );

  it.each([
    ['long, mildly negative news', 'BUY', -0.29, true],
    ['long, news at the -0.3 limit', 'BUY', -0.3, false],
    ['short, mildly positive news', 'SELL', 0.29, true],
    ['short, news at the +0.3 limit', 'SELL', 0.3, false],
    ['long, strongly positive news', 'BUY', 0.9, true],
  ] as const)('F4: %s', (_name, side, news, expected) => {
    const base = filterInput({ dir: directionOf(side) });
    const input = { ...base, ctx: { ...base.ctx, newsScore: news } };

    expect(outcome(input, 'F4')?.passed).toBe(expected);
  });

  it('F5 is informational: spread and depth are enforced by the risk manager', () => {
    const f5 = outcome(filterInput(), 'F5');

    expect(f5).toMatchObject({ passed: true, required: false });
  });

  it.each([
    ['no known sector', undefined, [], true],
    ['same sector already open', 'IT', ['IT'], false],
    ['different sector open', 'IT', ['BANK'], true],
  ] as const)('F6: %s', (_name, sector, open, expected) => {
    expect(
      outcome(filterInput({ sector, openSectors: new Set(open) }), 'F6')
        ?.passed,
    ).toBe(expected);
  });

  it('F6 blocks another financial-services position using the loaded reference sectors', () => {
    const sectors = new ConfigSectors();
    const openSector = sectors.sectorOf('NSE:HDFCBANK');
    expect(openSector).toBe('FINANCIAL SERVICES');
    expect(
      outcome(
        filterInput({
          sector: sectors.sectorOf('NSE:ICICIBANK'),
          openSectors: new Set(openSector ? [openSector] : []),
        }),
        'F6',
      )?.passed,
    ).toBe(false);
  });

  it.each([
    [undefined, true],
    [1, false],
    [2, true],
  ])(
    'F7: %s candles since the last stop-out -> passed=%s',
    (since, expected) => {
      expect(
        outcome(filterInput({ candlesSinceStopOut: since }), 'F7')?.passed,
      ).toBe(expected);
    },
  );

  it.each([
    [7.5, true],
    [7.51, false],
  ])(
    'F8: candle range %s -> passed=%s (limit 2.5 x ATR5)',
    (range, expected) => {
      expect(
        outcome(
          filterInput(
            {},
            { high: 495 + range, low: 495, close: 496, open: 495 },
          ),
          'F8',
        )?.passed,
      ).toBe(expected);
    },
  );
});

describe('Layer 5: stop loss (S1-S5)', () => {
  it('S2: structure minus buffer (Example 1: 498.00 - 0.30 = 497.70, risk 2.95)', () => {
    const stop = computeStop(LONG, 500.65, 498, 3, 0.05);

    expect(stop).toMatchObject({ ok: true, stop: 497.7, risk: 2.95 });
  });

  it('uses 2 ticks as the buffer when that is larger than 0.1 ATR5', () => {
    const stop = computeStop(LONG, 100, 99.8, 0.4, 0.05);

    expect(stop).toMatchObject({ ok: true, stop: 99.7 }); // buffer 0.10 > 0.04
  });

  it('S3: a stop tighter than 0.5 ATR5 is widened to that minimum', () => {
    const stop = computeStop(LONG, 500.65, 500, 3, 0.05); // risk 0.95 < 1.5

    expect(stop).toMatchObject({ ok: true, stop: 499.15, risk: 1.5 });
    expect(stop.results.find((r) => r.id === 'S3')?.detail).toContain(
      'widened',
    );
  });

  it.each([
    ['exactly 1.5 ATR5 is allowed', 94.4, true],
    ['just above 1.5 ATR5 is skipped', 94.35, false],
  ])('S4: %s', (_name, structure, ok) => {
    // entry 100, ATR5 4 -> max risk 6, buffer 0.4
    const stop = computeStop(LONG, 100, structure, 4, 0.05);

    expect(stop.ok).toBe(ok);
    expect(stop.results.find((r) => r.id === 'S4')?.passed).toBe(ok);
  });

  it('S4 never tightens a wide stop to make it fit (no stop is returned)', () => {
    const stop = computeStop(LONG, 100, 90, 4, 0.05);

    expect(stop).toEqual({ ok: false, results: expect.any(Array) });
  });

  it('honours a setup-specific buffer (breakout: 0.5 ATR5)', () => {
    const stop = computeStop(LONG, 506.1, 505.8, 3, 0.05, { buffer: 1.5 });

    expect(stop).toMatchObject({ ok: true, stop: 504.3, risk: 1.8 });
  });

  it('SHORT mirrors: stop above the structure, widened upwards', () => {
    expect(computeStop(SHORT, 1_499.35, 1_502, 3, 0.05)).toMatchObject({
      ok: true,
      stop: 1_502.3,
      risk: 2.95,
    });
    expect(computeStop(SHORT, 1_499.35, 1_500, 3, 0.05)).toMatchObject({
      ok: true,
      stop: 1_500.85, // widened to 1.5 above the entry
      risk: 1.5,
    });
  });

  it('rejects a structure that sits on the wrong side of the entry', () => {
    expect(computeStop(LONG, 100, 101, 3, 0.05).ok).toBe(false);
  });

  it('S1, S5: records that a stop always exists and that distance limits belong to the risk manager', () => {
    const results = computeStop(LONG, 500.65, 498, 3, 0.05).results;

    expect(results.find((r) => r.id === 'S1')?.passed).toBe(true);
    expect(results.find((r) => r.id === 'S5')).toMatchObject({
      passed: true,
      required: false,
    });
  });
});

describe('Layer 6: targets (T1-T4)', () => {
  const zones = [488, 505.8, 510];

  it('T1 is +1R and T2 stops just before the next level (Example 1)', () => {
    const t = computeTargets(LONG, 500.65, 2.95, zones, 3, 0.05);

    expect(t.t1).toBe(503.6);
    expect(t.t2).toBe(505.5); // 505.80 - 0.1R
  });

  it('T2 is +2R when the next level is further away', () => {
    const t = computeTargets(LONG, 500.65, 2.95, [488, 520], 3, 0.05);

    expect(t.t2).toBe(506.55);
  });

  it('T2 is +2R when there is no level at all', () => {
    expect(computeTargets(LONG, 100, 2, [], 1, 0.05).t2).toBe(104);
  });

  it('T3: flags (without blocking) a T2 below 1.5R', () => {
    const t = computeTargets(LONG, 100, 2, [102.9], 0.5, 0.05); // T2 102.70 = 1.35R

    expect(t.results.find((r) => r.id === 'T3')).toMatchObject({
      passed: false,
      required: false,
    });
  });

  it('SHORT mirrors: targets below the entry, T2 just above the next support', () => {
    const t = computeTargets(
      SHORT,
      1_499.35,
      2.95,
      [1_494.2, 1_512, 1_490],
      3,
      0.05,
    );

    expect(t.t1).toBe(1_496.4);
    expect(t.t2).toBe(1_494.5); // support 1494.20 + 0.1R
  });

  it('rounds targets to the tick', () => {
    const t = computeTargets(LONG, 100.05, 1.37, [], 1, 0.05);

    expect(t.t1).toBe(101.4);
    expect(t.t2).toBe(102.8);
  });
});

describe('snapshot factory sanity', () => {
  it('builds a candle that ends at the requested IST time', () => {
    expect(snapshot5m('10:05').ts.toISOString()).toBe(
      '2026-12-17T04:35:00.000Z',
    );
  });
});
