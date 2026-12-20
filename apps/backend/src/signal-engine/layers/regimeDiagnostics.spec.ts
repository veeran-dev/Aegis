import { regimeDiagnostics } from './regimeDiagnostics';

const baseline = Array.from({ length: 20 }, () => 1);

describe('observe-only regime diagnostics', () => {
  it('classifies trend strength from ADX and reports EMA slope without changing regime', () => {
    expect(
      regimeDiagnostics({
        adx14: 25,
        ema9SlopePct: 0.1,
        currentAtrPct: 1,
        previousAtrPcts: baseline,
      }),
    ).toEqual({
      adx14: 25,
      ema9SlopePct: 0.1,
      trendStrength: 'TRENDING',
      volatility: 'NORMAL',
    });
  });

  it.each([
    [0.75, 'LOW'],
    [1, 'NORMAL'],
    [1.5, 'HIGH'],
  ] as const)(
    'classifies current ATR%% ratio %s as %s',
    (currentAtrPct, volatility) => {
      expect(
        regimeDiagnostics({
          adx14: 10,
          ema9SlopePct: -0.1,
          currentAtrPct,
          previousAtrPcts: baseline,
        }).volatility,
      ).toBe(volatility);
    },
  );

  it('leaves diagnostics unknown until inputs are warmed up', () => {
    expect(
      regimeDiagnostics({
        adx14: undefined,
        ema9SlopePct: undefined,
        currentAtrPct: Number.NaN,
        previousAtrPcts: baseline.slice(1),
      }),
    ).toEqual({
      trendStrength: 'UNKNOWN',
      volatility: 'UNKNOWN',
    });
  });
});
