import { istAt } from '../../test/factories/signals';
import {
  exampleOneInput,
  exampleOneWindow,
  levels,
  orbInput,
  snapshot5m,
} from '../../test/factories/signals';
import { rules } from '../config/rules';
import type { LevelsSnapshot } from '../types/levels';
import { evaluateStock } from './evaluate';
import { SimClock } from '../clock/simClock';
import {
  InstrumentMaster,
  InstrumentTickSizes,
} from '../market-data/instrumentMaster';
import { RecordingLogger } from '../../test/mocks/memoryEventStore';

describe('rules section 13, Example 1: VWAP pullback long', () => {
  it('uses the instrument master tick for all prices of a high-priced stock', async () => {
    const clock = new SimClock(istAt('08:00:00'));
    const logger = new RecordingLogger();
    const master = new InstrumentMaster(
      clock,
      {
        listInstruments: async () => [
          {
            symbol: 'NSE:TCS',
            instrumentToken: 1,
            tickSize: 0.1,
            lotSize: 1,
          },
        ],
      },
      logger,
    );
    await master.load();
    const provider = new InstrumentTickSizes(clock, master, {}, logger);
    const base = exampleOneInput();
    const factor = 6.8;
    const window = base.window.map((candle) => ({
      ...candle,
      open: candle.open * factor,
      high: candle.high * factor,
      low: candle.low * factor,
      close: candle.close * factor,
      vwap: candle.vwap * factor,
      ema9: candle.ema9 * factor,
      ema20: candle.ema20 * factor,
      atr14: candle.atr14 * factor,
    }));
    const original = levels();
    const highLevels = {
      ...original,
      pdh: original.pdh * factor,
      pdl: original.pdl * factor,
      pdc: original.pdc * factor,
      pivot: original.pivot * factor,
      tc: original.tc * factor,
      bc: original.bc * factor,
      r1: original.r1 * factor,
      r2: original.r2 * factor,
      s1: original.s1 * factor,
      s2: original.s2 * factor,
      atrDaily: original.atrDaily * factor,
      atr5: original.atr5 * factor,
      dailyEma20: original.dailyEma20 * factor,
      zones: original.zones.map((zone) => zone * factor),
    };
    const { signal, evaluation } = evaluateStock({
      ...base,
      window,
      snapshot: window[window.length - 1],
      levels: highLevels,
      tickSize: provider.tickSize('NSE:TCS'),
    });
    expect(evaluation.outcome).toBe('SIGNAL');
    expect(signal).toBeDefined();
    for (const price of [
      signal?.entry,
      signal?.stopLoss,
      signal?.t1,
      signal?.t2,
    ]) {
      expect(price).toBeDefined();
      expect((price ?? 0) * 10).toBeCloseTo(Math.round((price ?? 0) * 10), 8);
    }
  });

  it('produces entry 500.65, stop 497.70, T1 503.60, T2 505.50 to the tick', () => {
    const { signal, evaluation } = evaluateStock(exampleOneInput());

    expect(evaluation.outcome).toBe('SIGNAL');
    expect(signal).toMatchObject({
      symbol: 'NSE:TCS',
      side: 'BUY',
      setup: 'VWAP_PULLBACK',
      entryType: 'STOP',
      entry: 500.65,
      stopLoss: 497.7,
      riskPerShare: 2.95,
      t1: 503.6,
      t2: 505.5,
      sizeMultiplier: 1,
      regime: 'TREND_UP',
      rulesVersion: 'v1',
    });
    // buy-stop valid for one candle after the 11:00 close
    expect(signal?.validUntil).toEqual(istAt('11:05:00'));
  });

  it("records every layer's rule IDs in the signal", () => {
    const { signal } = evaluateStock(exampleOneInput());

    const ids = new Set(signal?.rules.map((r) => r.id));
    for (const id of [
      'G1',
      'G2',
      'G3',
      'G4',
      'G5',
      'G6',
      'G7',
      'G8',
      'R1',
      'C1',
      'C2',
      'C3',
      'C4',
      'C5',
      'C6',
      'C7',
      'S1',
      'S2',
      'S3',
      'S4',
      'S5',
      'T1',
      'T2',
      'T3',
      'F1',
      'F2',
      'F3',
      'F4',
      'F5',
      'F6',
      'F7',
      'F8',
    ]) {
      expect(ids).toContain(id);
    }
    expect(signal?.rules.every((r) => r.passed || !r.required)).toBe(true);
  });

  it('ranks by volRatio x room-to-T2 in R x (1 + |news|)', () => {
    const result = evaluateStock(exampleOneInput({ newsScore: 0.2 }));

    // volRatio 1.4, T2 = (505.50 - 500.65) / 2.95 R
    expect(result.score).toBeCloseTo(1.4 * (4.85 / 2.95) * 1.2, 6);
  });

  it('skips the setup when the trigger candle is not strong enough (C6 boundary)', () => {
    const window = exampleOneWindow();
    const trigger = { ...window[11], volRatio: 1.19 };
    const input = exampleOneInput({
      window: [...window.slice(0, 11), trigger],
      snapshot: trigger,
    });

    const { signal, evaluation } = evaluateStock(input);

    expect(signal).toBeUndefined();
    expect(evaluation.reason).toBe('no setup fired');
    expect(evaluation.results.find((r) => r.id === 'C6')?.passed).toBe(false);
  });
});

describe('rules section 13, Example 2: ORB skipped', () => {
  it('fails A2 when the opening range is too wide (28 vs allowed 5-12)', () => {
    const candle = snapshot5m('09:50', {
      close: 1_215,
      high: 1_216,
      low: 1_205,
      open: 1_208,
      vwap: 1_200,
      volRatio: 2,
      atr14: 4,
      ema9: 1_205,
      ema20: 1_200,
    });
    const input = exampleOneInput({
      snapshot: candle,
      window: [candle],
      levels: levels({
        orh: 1_210,
        orl: 1_182,
        orSize: 28,
        atrDaily: 40,
        gapPct: 0.5,
        pdh: 1_300,
        zones: [1_100, 1_300],
      }),
    });

    const { signal, evaluation } = evaluateStock(input);

    expect(signal).toBeUndefined();
    const a2 = evaluation.results.find((r) => r.id === 'A2');
    expect(a2?.passed).toBe(false);
    expect(a2?.detail).toContain('5');
    expect(a2?.detail).toContain('12');
  });
});

describe('rules section 13, Example 3: stop too wide', () => {
  it('skips with S4 when the level-breakout risk (2.80) exceeds 1.5 x ATR5 (2.40)', () => {
    // BREAK mode is not the default, so build the candidate through the stop
    // layer directly with the example's numbers.
    const { computeStop } = jest.requireActual(
      './layers/stop',
    ) as typeof import('./layers/stop');
    const { directionOf } = jest.requireActual(
      '../shared/direction',
    ) as typeof import('../shared/direction');

    const outcome = computeStop(directionOf('BUY'), 820, 818, 1.6, 0.05, {
      buffer: 0.5 * 1.6,
    });

    expect(outcome.ok).toBe(false);
    const s4 = outcome.results.find((r) => r.id === 'S4');
    expect(s4?.passed).toBe(false);
    expect(s4?.detail).toContain('2.8'); // risk 820 - 817.20
    expect(s4?.detail).toContain('2.4');
  });
});

describe('evaluateStock layer ordering and skip reasons', () => {
  it('skips a dirty snapshot first', () => {
    const base = exampleOneInput();
    const dirty = { ...base.snapshot, dirty: true };

    const { evaluation } = evaluateStock({ ...base, snapshot: dirty });

    expect(evaluation).toMatchObject({
      outcome: 'SKIPPED',
      reason: 'dirty snapshot, evaluation skipped',
      layer: 0,
    });
  });

  it('records and stops when the symbol is not IDLE', () => {
    const { evaluation } = evaluateStock(
      exampleOneInput({ machineState: 'IN_POSITION' }),
    );

    expect(evaluation.reason).toBe('symbol state IN_POSITION');
    expect(evaluation.results).toEqual([]);
  });

  it('stops at layer 0 and lists every failed gate', () => {
    const base = exampleOneInput();

    const { evaluation } = evaluateStock({
      ...base,
      gates: { ...base.gates, killSwitch: true, feed: 'DEGRADED' },
    });

    expect(evaluation.layer).toBe(0);
    expect(evaluation.reason).toBe('gates failed: G1,G2');
    expect(evaluation.results.filter((r) => r.id.startsWith('G'))).toHaveLength(
      8,
    );
  });

  it('skips at layer 1 when the Nifty regime is not available', () => {
    const { evaluation } = evaluateStock(
      exampleOneInput({ regime: undefined }),
    );

    expect(evaluation).toMatchObject({
      layer: 1,
      reason: 'Nifty regime unavailable',
    });
    expect(evaluation.regime).toBeUndefined();
  });

  it('skips at layer 2 when the regime forbids the bias', () => {
    const { evaluation } = evaluateStock(
      exampleOneInput({ regime: 'TREND_DOWN', bias: 'LONG' }),
    );

    expect(evaluation).toMatchObject({ layer: 2, outcome: 'SKIPPED' });
    expect(evaluation.bias).toBe('NONE');
  });

  it('rejects a trade whose stop is too wide at layer 5 without tightening it', () => {
    // ATR5 2.0: zone [497.5, 499.5], max risk 3.0. Pullback low 497.6 gives a
    // stop at 497.4 (buffer 0.2) and a risk of 3.25.
    const window = exampleOneWindow().map((c, i) => ({
      ...c,
      atr14: 2,
      ema9: 499.1,
      ema20: 497.9,
      low: i === 8 ? 497.6 : c.low,
    }));

    const { evaluation } = evaluateStock(
      exampleOneInput({ window, snapshot: window[11] }),
    );

    expect(evaluation.reason).toBe('stop rejected: S4');
    expect(evaluation.layer).toBe(5);
  });

  it('fails at layer 4 and lists the failing filters', () => {
    const window = exampleOneWindow();
    const hot = { ...window[11], rsi14: 64 };
    const input = exampleOneInput({
      window: [...window.slice(0, 11), hot],
      snapshot: hot,
      newsScore: -0.4,
    });

    const { evaluation, signal } = evaluateStock(input);

    expect(signal).toBeUndefined();
    expect(evaluation).toMatchObject({
      layer: 4,
      reason: 'filters failed: F4',
    });
  });

  it('halves the size in a SIDEWAYS regime and only allows the pullback setup', () => {
    const { signal, evaluation } = evaluateStock(
      exampleOneInput({ regime: 'SIDEWAYS' }),
    );

    expect(signal?.sizeMultiplier).toBe(0.5);
    expect(evaluation.setupTried).toEqual(['VWAP_PULLBACK']);
  });
});

describe('experiments orbLite and sidewaysAllSetups', () => {
  const withRules = (changes: {
    requireBias?: boolean;
    dayTypeGate?: 'CPR' | 'CPR_OR_TREND' | 'OFF';
    sidewaysSetups?: 'PULLBACK_ONLY' | 'ALL';
  }) => ({
    ...rules,
    orb: {
      ...rules.orb,
      ...(changes.requireBias !== undefined
        ? { requireBias: changes.requireBias }
        : {}),
      ...(changes.dayTypeGate ? { dayTypeGate: changes.dayTypeGate } : {}),
    },
    regime: {
      ...rules.regime,
      ...(changes.sidewaysSetups
        ? { sidewaysSetups: changes.sidewaysSetups }
        : {}),
    },
  });
  const orbLite = withRules({ requireBias: false, dayTypeGate: 'OFF' });
  const orbLiteSideways = withRules({
    requireBias: false,
    dayTypeGate: 'OFF',
    sidewaysSetups: 'ALL',
  });
  // A 10:00 close at 503 above an opening range high of 502, stock without a direction.
  const noDirection = (fields: Partial<Parameters<typeof orbInput>[0]> = {}) =>
    orbInput({ bias: 'NONE', ...fields });

  it('live rules: a stock without a direction is skipped before any setup', () => {
    const { evaluation } = evaluateStock(noDirection());
    expect(evaluation.reason).toBe('bias NONE not tradable in TREND_UP');
    expect(evaluation.setupTried).toEqual([]);
  });

  it('ORB-lite: tries ORB alone, on the side of the opening-range break', () => {
    const { evaluation, signal } = evaluateStock(noDirection(), orbLite);
    expect(evaluation.setupTried).toEqual(['ORB']);
    expect(evaluation.results.find((r) => r.id === 'BIAS')).toMatchObject({
      passed: true,
      detail: expect.stringContaining(
        'ORB-lite: BUY from the opening-range break',
      ),
    });
    expect(evaluation.results.find((r) => r.id === 'A1')).toMatchObject({
      passed: true,
    });
    expect(signal?.side).toBe('BUY');
    expect(signal?.setup).toBe('ORB');
  });

  it('ORB-lite keeps the regime: no long breakout in a falling market', () => {
    const { evaluation } = evaluateStock(
      noDirection({ regime: 'TREND_DOWN' }),
      orbLite,
    );
    expect(evaluation.reason).toBe('bias NONE not tradable in TREND_DOWN');
  });

  it('ORB-lite skips a stock whose own direction points the other way', () => {
    // A LONG stock in a falling market breaks down: the regime would allow a
    // short, but the stock's own direction says up, so ORB-lite stays out.
    const base = noDirection({ bias: 'LONG', regime: 'TREND_DOWN' });
    const breakDown = {
      ...base.snapshot,
      close: 496,
      low: 495.8,
      open: 497.5,
      vwap: 499,
    };
    const { evaluation } = evaluateStock(
      { ...base, snapshot: breakDown, window: [breakDown] },
      orbLite,
    );
    expect(evaluation.reason).toBe('bias LONG not tradable in TREND_DOWN');
    expect(evaluation.setupTried).toEqual([]);
  });

  it('ORB-lite takes a short breakdown for a stock without a direction', () => {
    const base = noDirection({ regime: 'TREND_DOWN' });
    const breakDown = {
      ...base.snapshot,
      close: 496,
      low: 495.8,
      open: 497.5,
      vwap: 499,
    };
    const { evaluation } = evaluateStock(
      { ...base, snapshot: breakDown, window: [breakDown] },
      orbLite,
    );
    expect(evaluation.setupTried).toEqual(['ORB']);
    expect(evaluation.results.find((r) => r.id === 'BIAS')?.detail).toContain(
      'ORB-lite: SELL',
    );
  });

  it('ORB-lite only inside the ORB window and only on a break', () => {
    const inside = noDirection();
    const noBreak = {
      ...inside,
      snapshot: { ...inside.snapshot, close: 501, high: 501.5 },
      window: [{ ...inside.snapshot, close: 501, high: 501.5 }],
    };
    expect(evaluateStock(noBreak, orbLite).evaluation.reason).toBe(
      'bias NONE not tradable in TREND_UP',
    );
    const late = {
      ...inside,
      snapshot: { ...inside.snapshot, ts: istAt('11:00:00') },
      window: [{ ...inside.snapshot, ts: istAt('11:00:00') }],
    };
    expect(evaluateStock(late, orbLite).evaluation.reason).toBe(
      'bias NONE not tradable in TREND_UP',
    );
  });

  it('SIDEWAYS: pullback only on live rules; every setup with sidewaysAllSetups', () => {
    const sideways = orbInput({ regime: 'SIDEWAYS' });
    expect(evaluateStock(sideways).evaluation.setupTried).toEqual([
      'VWAP_PULLBACK',
    ]);
    const all = evaluateStock(sideways, withRules({ sidewaysSetups: 'ALL' }));
    expect(all.evaluation.setupTried).toContain('ORB');
    // Still at the sideways half size.
    expect(all.signal?.sizeMultiplier).toBe(rules.regime.sidewaysSizeMult);
  });

  it('ORB-lite on a sideways day needs sidewaysAllSetups', () => {
    const sideways = noDirection({ regime: 'SIDEWAYS' });
    expect(evaluateStock(sideways, orbLite).evaluation.setupTried).toEqual([]);
    expect(
      evaluateStock(sideways, orbLiteSideways).evaluation.setupTried,
    ).toEqual(['ORB']);
  });

  it('day-type gate OFF lets ORB run on a CPR range day', () => {
    const range = orbInput({
      levels: {
        ...(orbInput().levels as LevelsSnapshot),
        dayType: 'RANGE_LIKELY',
      },
    });
    const live = evaluateStock(range).evaluation.results.find(
      (r) => r.id === 'A_DAYTYPE',
    );
    const off = evaluateStock(
      range,
      withRules({ dayTypeGate: 'OFF' }),
    ).evaluation.results.find((r) => r.id === 'A_DAYTYPE');
    expect(live?.passed).toBe(false);
    expect(off?.passed).toBe(true);
  });
});
