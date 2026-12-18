import type { EvaluationInput } from '../../src/signal-engine/evaluate';
import type { IndicatorSnapshot } from '../../src/types/indicators';
import type { LevelsSnapshot } from '../../src/types/levels';

const FIVE_MINUTES_MS = 5 * 60_000;

export const istAt = (time: string, date = '2026-12-17'): Date =>
  new Date(`${date}T${time}.000+05:30`);

/** A 5m indicator snapshot whose candle ends at `end` (IST "HH:MM"). */
export function snapshot5m(
  end: string,
  overrides: Partial<IndicatorSnapshot> = {},
): IndicatorSnapshot {
  return {
    symbol: 'NSE:TCS',
    timeframe: '5m',
    ts: istAt(`${end}:00`),
    open: 500,
    high: 501,
    low: 499,
    close: 500,
    volume: 1_000,
    vwap: 500,
    ema9: 500,
    ema20: 499,
    rsi14: 55,
    atr14: 3,
    volSma20: 1_000,
    volRatio: 1,
    candleBodyPct: 0.5,
    ready: true,
    dirty: false,
    ...overrides,
  };
}

export function levels(
  overrides: Partial<LevelsSnapshot> = {},
): LevelsSnapshot {
  return {
    symbol: 'NSE:TCS',
    tradeDate: '2026-12-17',
    pdh: 505.8,
    pdl: 488,
    pdc: 495,
    pivot: 496,
    tc: 495.5,
    bc: 496.5,
    cprWidthPct: 0.2,
    r1: 510,
    r2: 520,
    s1: 490,
    s2: 480,
    dailySwings: [],
    swingHighs: [],
    swingLows: [],
    atrDaily: 12,
    atr5: 3,
    dailyEma20: 494,
    dailyTrend: 'UP',
    dayType: 'NORMAL',
    zones: [488, 495.5, 505.8, 510],
    ...overrides,
  };
}

/** The 12 candles of rules Example 1 (VWAP pullback long), ending 11:00 IST. */
export function exampleOneWindow(): IndicatorSnapshot[] {
  const rows: Array<Partial<IndicatorSnapshot>> = [
    { open: 499.4, high: 500.4, low: 499.2, close: 500.2, volRatio: 1.1 },
    { open: 500.2, high: 501.0, low: 500.0, close: 500.8, volRatio: 1.2 },
    { open: 500.8, high: 501.4, low: 500.6, close: 501.2, volRatio: 1.3 },
    { open: 501.2, high: 501.8, low: 501.0, close: 501.6, volRatio: 1.2 },
    { open: 501.6, high: 502.1, low: 501.2, close: 501.9, volRatio: 1.4 },
    { open: 501.9, high: 502.0, low: 501.0, close: 501.2, volRatio: 0.7 },
    // swing high ^ (index 5: 502.0) then the pullback
    { open: 501.2, high: 501.3, low: 499.8, close: 500.0, volRatio: 0.7 },
    { open: 500.0, high: 500.2, low: 498.4, close: 498.9, volRatio: 0.7 },
    { open: 498.9, high: 499.2, low: 498.0, close: 498.6, volRatio: 0.7 },
    { open: 498.6, high: 499.8, low: 498.5, close: 499.4, volRatio: 0.7 },
    { open: 499.4, high: 499.9, low: 498.9, close: 499.0, volRatio: 0.7 },
    // trigger candle
    {
      open: 499.0,
      high: 500.6,
      low: 498.9,
      close: 500.4,
      volRatio: 1.4,
      rsi14: 56,
    },
  ];
  return rows.map((row, i) =>
    snapshot5m('10:05', {
      ts: new Date(
        istAt('11:00:00').getTime() - (rows.length - 1 - i) * FIVE_MINUTES_MS,
      ),
      ema9: 499.1,
      ema20: 497.9,
      vwap: 498.2,
      atr14: 3,
      candleBodyPct: 0.5,
      ...row,
    }),
  );
}

/** Baseline evaluation input: Example 1 with a healthy, tradable day. */
export function exampleOneInput(
  overrides: Partial<EvaluationInput> = {},
): EvaluationInput {
  const window = exampleOneWindow();
  return {
    symbol: 'NSE:TCS',
    machineState: 'IDLE',
    snapshot: window[window.length - 1],
    window,
    levels: levels(),
    tickSize: 0.05,
    newsScore: 0,
    bias: 'LONG',
    regime: 'TREND_UP',
    gates: {
      killSwitch: false,
      feed: 'HEALTHY',
      tradesToday: 0,
      maxTradesPerDay: 5,
      upcomingEvent: undefined,
      niftyChange15mPct: 0.1,
      niftyShockActive: false,
    },
    sector: undefined,
    openSectors: new Set<string>(),
    candlesSinceStopOut: undefined,
    newId: () => 'sig-1',
    createdAt: istAt('11:00:01'),
    ...overrides,
  };
}

/** Reflects a price around `axis` (all test prices sit on the 0.05 tick grid). */
const mirrorPrice = (price: number, axis: number): number =>
  Math.round((2 * axis - price) * 100) / 100;

export function mirrorSnapshot(
  s: IndicatorSnapshot,
  axis = 1_000,
): IndicatorSnapshot {
  return {
    ...s,
    open: mirrorPrice(s.open, axis),
    high: mirrorPrice(s.low, axis),
    low: mirrorPrice(s.high, axis),
    close: mirrorPrice(s.close, axis),
    vwap: mirrorPrice(s.vwap, axis),
    ema9: mirrorPrice(s.ema9, axis),
    ema20: mirrorPrice(s.ema20, axis),
    rsi14: 100 - s.rsi14,
  };
}

export function mirrorLevels(l: LevelsSnapshot, axis = 1_000): LevelsSnapshot {
  const m = (price: number | undefined) =>
    price === undefined ? undefined : mirrorPrice(price, axis);
  const ascending = (values: number[]) => [...values].sort((a, b) => a - b);
  const mirrored: LevelsSnapshot = {
    ...l,
    pdh: mirrorPrice(l.pdl, axis),
    pdl: mirrorPrice(l.pdh, axis),
    pdc: mirrorPrice(l.pdc, axis),
    pivot: mirrorPrice(l.pivot, axis),
    tc: mirrorPrice(l.tc, axis),
    bc: mirrorPrice(l.bc, axis),
    r1: mirrorPrice(l.s1, axis),
    s1: mirrorPrice(l.r1, axis),
    r2: mirrorPrice(l.s2, axis),
    s2: mirrorPrice(l.r2, axis),
    swingHighs: ascending(l.swingLows.map((p) => mirrorPrice(p, axis))),
    swingLows: ascending(l.swingHighs.map((p) => mirrorPrice(p, axis))),
    dailySwings: ascending(l.dailySwings.map((p) => mirrorPrice(p, axis))),
    zones: ascending(l.zones.map((p) => mirrorPrice(p, axis))),
    gapPct: l.gapPct === undefined ? undefined : -l.gapPct,
    dailyTrend:
      l.dailyTrend === 'UP' ? 'DOWN' : l.dailyTrend === 'DOWN' ? 'UP' : 'FLAT',
  };
  const orh = m(l.orl);
  const orl = m(l.orh);
  if (orh !== undefined) mirrored.orh = orh;
  else delete mirrored.orh;
  if (orl !== undefined) mirrored.orl = orl;
  else delete mirrored.orl;
  return mirrored;
}

/** The exact SHORT counterpart of a LONG evaluation input. */
export function mirrorInput(
  input: EvaluationInput,
  axis = 1_000,
): EvaluationInput {
  const window = input.window.map((s) => mirrorSnapshot(s, axis));
  return {
    ...input,
    window,
    snapshot: window[window.length - 1],
    levels: input.levels ? mirrorLevels(input.levels, axis) : undefined,
    bias:
      input.bias === 'LONG'
        ? 'SHORT'
        : input.bias === 'SHORT'
        ? 'LONG'
        : 'NONE',
    regime:
      input.regime === 'TREND_UP'
        ? 'TREND_DOWN'
        : input.regime === 'TREND_DOWN'
        ? 'TREND_UP'
        : input.regime,
    newsScore: -input.newsScore,
  };
}

/** A passing ORB long at 10:00 IST (A1-A6 all satisfied). */
export function orbInput(
  overrides: Partial<EvaluationInput> = {},
): EvaluationInput {
  const candle = snapshot5m('10:00', {
    open: 501.8,
    high: 503.2,
    low: 501.6,
    close: 503,
    vwap: 500.5,
    ema9: 502,
    ema20: 500,
    volRatio: 1.6,
    atr14: 3,
    candleBodyPct: 0.75,
  });
  return exampleOneInput({
    snapshot: candle,
    window: [candle],
    levels: levels({
      orh: 502,
      orl: 497,
      orSize: 5,
      atrDaily: 20,
      gapPct: 0.5,
      zones: [488, 495.5, 510, 515],
    }),
    ...overrides,
  });
}

/** A passing RETEST-mode level breakout long at 11:30 IST (B1-B7 satisfied). */
export function breakoutInput(
  overrides: Partial<EvaluationInput> = {},
): EvaluationInput {
  const earlier = snapshot5m('11:25', {
    open: 504,
    high: 505.6,
    low: 503.8,
    close: 504.5,
    vwap: 503,
    ema9: 504,
    ema20: 502,
  });
  const candle = snapshot5m('11:30', {
    open: 504.8,
    high: 506.8,
    low: 504.6,
    close: 506.5,
    vwap: 503,
    ema9: 505,
    ema20: 503,
    volRatio: 2,
    atr14: 3,
    candleBodyPct: 0.77,
  });
  return exampleOneInput({
    snapshot: candle,
    window: [earlier, candle],
    levels: levels({ zones: [488, 495.5, 505.8, 510, 515] }),
    ...overrides,
  });
}

/** The levels of an evaluation input; the fixtures always provide them. */
export function requireLevels(input: EvaluationInput): LevelsSnapshot {
  if (!input.levels) throw new Error('fixture has no levels');
  return input.levels;
}
