import {
  allowedDirections,
  intersectBias,
  niftyRegime,
  type NiftyState,
} from './regime';
import { stockBias, type BiasInput } from './bias';

const nifty = (overrides: Partial<NiftyState> = {}): NiftyState => ({
  close: 24_000,
  vwap: 23_950,
  ema9_15m: 24_000,
  ema20_15m: 23_900,
  dayChangePct: 0.4,
  ...overrides,
});

describe('Layer 1: niftyRegime', () => {
  it.each([
    ['above VWAP, EMA9 > EMA20, moved enough', nifty(), 'TREND_UP'],
    [
      'below VWAP, EMA9 < EMA20, moved enough',
      nifty({
        close: 23_900,
        ema9_15m: 23_800,
        ema20_15m: 23_900,
        dayChangePct: -0.4,
      }),
      'TREND_DOWN',
    ],
    [
      'trend alignment but too small a move',
      nifty({ dayChangePct: 0.24 }),
      'SIDEWAYS',
    ],
    ['above VWAP but EMAs bearish', nifty({ ema9_15m: 23_800 }), 'SIDEWAYS'],
    ['price exactly at VWAP', nifty({ close: 23_950 }), 'SIDEWAYS'],
  ] as const)('%s -> %s', (_name, state, expected) => {
    expect(niftyRegime(state)).toBe(expected);
  });

  it('treats a day move of exactly 0.25% as enough (boundary)', () => {
    expect(niftyRegime(nifty({ dayChangePct: 0.25 }))).toBe('TREND_UP');
    expect(
      niftyRegime(
        nifty({
          close: 23_900,
          ema9_15m: 23_800,
          ema20_15m: 23_900,
          dayChangePct: -0.25,
        }),
      ),
    ).toBe('TREND_DOWN');
  });
});

describe('allowedDirections', () => {
  it('TREND_UP allows longs only, TREND_DOWN shorts only, at full size', () => {
    expect(allowedDirections('TREND_UP', 0)).toEqual({
      long: true,
      short: false,
      sizeMultiplier: 1,
    });
    expect(allowedDirections('TREND_DOWN', 0)).toEqual({
      long: false,
      short: true,
      sizeMultiplier: 1,
    });
  });

  it('SIDEWAYS allows both directions, only the pullback setup, at half size', () => {
    expect(allowedDirections('SIDEWAYS', 0)).toEqual({
      long: true,
      short: true,
      onlySetups: ['VWAP_PULLBACK'],
      sizeMultiplier: 0.5,
    });
  });

  it.each([
    ['TREND_DOWN', 0.5, { long: true, short: true }],
    ['TREND_DOWN', 0.49, { long: false, short: true }],
    ['TREND_UP', -0.5, { long: true, short: true }],
    ['TREND_UP', -0.49, { long: true, short: false }],
  ] as const)('R1-X: %s with news %s allows %j', (regime, news, expected) => {
    const allowed = allowedDirections(regime, news);

    expect({ long: allowed.long, short: allowed.short }).toEqual(expected);
  });

  it('R1-X trades the exception at half size', () => {
    expect(allowedDirections('TREND_DOWN', 0.6).sizeMultiplier).toBe(0.5);
  });

  it('news does not change a regime that already allows both directions', () => {
    expect(allowedDirections('SIDEWAYS', 0.9)).toEqual(
      allowedDirections('SIDEWAYS', 0),
    );
  });
});

describe('intersectBias', () => {
  it.each([
    ['LONG', { long: true, short: false }, 'LONG'],
    ['LONG', { long: false, short: true }, 'NONE'],
    ['SHORT', { long: false, short: true }, 'SHORT'],
    ['SHORT', { long: true, short: false }, 'NONE'],
    ['NONE', { long: true, short: true }, 'NONE'],
  ] as const)('%s with %j -> %s', (bias, dirs, expected) => {
    expect(intersectBias(bias, { ...dirs, sizeMultiplier: 1 })).toBe(expected);
  });
});

function biasInput(overrides: Partial<BiasInput> = {}): BiasInput {
  return {
    price: 505,
    dailyClose: 502,
    dailyEma20: 498,
    pdh: 506,
    pdl: 490,
    tc: 500,
    bc: 499,
    m15: { close: 505, ema9: 503, ema20: 500, vwap: 502 },
    ...overrides,
  };
}

describe('Layer 2: stockBias', () => {
  it('LONG when daily context, 15m trend and CPR position all agree', () => {
    expect(stockBias(biasInput())).toBe('LONG');
  });

  it('SHORT is the mirror', () => {
    expect(
      stockBias(
        biasInput({
          price: 495,
          dailyClose: 498,
          dailyEma20: 502,
          m15: { close: 495, ema9: 497, ema20: 500, vwap: 498 },
        }),
      ),
    ).toBe('SHORT');
  });

  it.each([
    ['daily is down', { dailyClose: 490, dailyEma20: 498, pdh: 520 }],
    [
      '15m EMAs bearish',
      { m15: { close: 505, ema9: 499, ema20: 500, vwap: 502 } },
    ],
    [
      '15m close below VWAP',
      { m15: { close: 501, ema9: 503, ema20: 500, vwap: 502 } },
    ],
    ['price inside the CPR', { price: 499.5 }],
  ] as const)('NONE when %s', (_name, overrides) => {
    expect(stockBias(biasInput(overrides))).toBe('NONE');
  });

  it('accepts daily-up through PDH even when the last close is below the EMA20', () => {
    expect(
      stockBias(biasInput({ dailyClose: 490, dailyEma20: 498, pdh: 504 })),
    ).toBe('LONG');
  });

  it('is NONE exactly on the CPR edge (boundary)', () => {
    expect(stockBias(biasInput({ price: 500 }))).toBe('NONE');
  });
});
