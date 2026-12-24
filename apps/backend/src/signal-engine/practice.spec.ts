import {
  exampleOneInput,
  levels,
  snapshot5m,
} from '../../test/factories/signals';
import { deepFreeze } from '../config/deepFreeze';
import { riskConfig } from '../config/risk';
import { ratesFor } from '../shared/charges';
import { costToRiskOf } from '../shared/tradeCost';
import type { IndicatorSnapshot } from '../types/indicators';
import { evaluatePractice, type PracticeInput } from './practice';

type Bar = [open: number, high: number, low: number, close: number];

/** 5m candles from 09:15, one per bar. */
function candles(symbol: string, bars: Bar[]): IndicatorSnapshot[] {
  return bars.map(([open, high, low, close], i) => {
    const end = 9 * 60 + 20 + i * 5;
    const hhmm = `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(
      end % 60,
    ).padStart(2, '0')}`;
    return snapshot5m(hhmm, { symbol, open, high, low, close });
  });
}

const flat = (n: number, price = 500): Bar[] =>
  Array.from({ length: n }, () => [price, price + 1, price - 1, price]);

const INDEX = 'NSE:NIFTY 50';

function input(
  bars: Bar[],
  overrides: Partial<PracticeInput> = {},
  indexClose = 24_100,
): PracticeInput {
  const window = candles('NSE:TCS', bars);
  return {
    ...exampleOneInput(),
    levels: levels({ pdc: 500 }),
    window,
    snapshot: window[window.length - 1],
    indexWindow: candles(
      INDEX,
      bars.map(() => [24_050, 24_110, 24_000, indexClose]),
    ),
    indexPreviousClose: 24_020,
    taken: false,
    ...overrides,
  };
}

const failed = (result: ReturnType<typeof evaluatePractice>) =>
  result?.evaluation.results
    .filter((r) => r.required && !r.passed)
    .map((r) => r.id);

/** 30 quiet minutes, then a 15-minute close at `close`. */
const breakout = (close: number): Bar[] => [
  ...flat(8),
  [500, Math.max(500, close), Math.min(500, close), close],
];
/** Opens `open`, drifts to `close` by 09:45. */
const gap = (open: number, close: number): Bar[] => [
  ...flat(5, open),
  [open, Math.max(open, close), Math.min(open, close), close],
];

describe('practice mode: first 30-minute breakout', () => {
  it('trades the first 15-minute close beyond the range, in both directions', () => {
    const long = evaluatePractice(input(breakout(502)));
    const short = evaluatePractice(input(breakout(498), {}, 24_000));

    expect(long?.signal).toMatchObject({
      setup: 'PRACTICE_ORB',
      side: 'BUY',
      entryType: 'LIMIT',
      entry: 502.25,
      rulesVersion: 'v1+practice',
      sizeMultiplier: 1,
    });
    expect(long?.score).toBe(0);
    expect(short?.signal).toMatchObject({ side: 'SELL', entry: 497.75 });
  });

  it('widens a close stop until the charges fit the cost limit', () => {
    const signal = evaluatePractice(input(breakout(502)))?.signal;
    if (!signal) throw new Error('expected a signal');
    const quantity = Math.floor(
      (riskConfig.capital * riskConfig.maxPositionValuePct) / signal.entry,
    );

    expect(signal.stopLoss).toBeLessThan(499);
    expect(signal.t1 - signal.entry).toBeCloseTo(signal.riskPerShare, 5);
    expect(signal.t2 - signal.entry).toBeCloseTo(2 * signal.riskPerShare, 5);
    expect(
      costToRiskOf({ ...signal, quantity }, ratesFor('2026-12-17'))?.ratio,
    ).toBeLessThanOrEqual(riskConfig.maxCostToRiskR);
  });

  it('skips a range too wide for the maximum stop', () => {
    const bars = breakout(502);
    bars[0] = [500, 501, 490, 500];

    const result = evaluatePractice(input(bars));

    expect(result?.signal).toBeUndefined();
    expect(failed(result)).toEqual(['P4']);
    expect(result?.evaluation.reason).toBe('practice failed: P4');
  });

  it.each([
    ['a close exactly at the range high', breakout(501)],
    ['a close that is not on a 15-minute mark', breakout(502).slice(1)],
    [
      'a second close outside the range',
      [...breakout(502), ...flat(3, 503)] as Bar[],
    ],
  ])('ignores %s', (_, bars) => {
    expect(evaluatePractice(input(bars))).toBeUndefined();
  });

  it('accepts the 12:00 close but nothing later', () => {
    const at = (n: number): Bar[] => [...flat(n - 1), [500, 502, 500, 502]];

    expect(evaluatePractice(input(at(33)))?.signal).toBeDefined();
    expect(evaluatePractice(input(at(36)))).toBeUndefined();
  });
});

describe('practice mode: gap that keeps going', () => {
  it('trades with the gap, with the stop behind the day so far', () => {
    const up = evaluatePractice(input(gap(506, 508)));
    const down = evaluatePractice(input(gap(494, 492), {}, 24_000));

    expect(up?.signal).toMatchObject({ setup: 'PRACTICE_GAP', side: 'BUY' });
    expect(up?.signal?.stopLoss).toBeLessThanOrEqual(505);
    expect(down?.signal).toMatchObject({ setup: 'PRACTICE_GAP', side: 'SELL' });
  });

  it.each([
    ['a gap of exactly 1%', gap(505, 507)],
    ['a gap that is fading', gap(506, 505.5)],
  ])('ignores %s', (_, bars) => {
    expect(evaluatePractice(input(bars))).toBeUndefined();
  });
});

describe('practice mode: what still blocks it', () => {
  it.each<[string, string, Partial<PracticeInput>, number]>([
    ['P3', 'Nifty below its previous close', {}, 24_010],
    ['P3', 'Nifty above its previous close but below its open', {}, 24_040],
    [
      'P3',
      'an unknown previous close',
      { indexPreviousClose: undefined },
      24_100,
    ],
    ['P3', 'no Nifty candles', { indexWindow: [] }, 24_100],
    ['P5', 'news against the trade', { newsScore: -0.3 }, 24_100],
    [
      'P6',
      'an open position in the same sector',
      { sector: 'IT', openSectors: new Set(['IT']) },
      24_100,
    ],
  ])('%s: %s', (id, _, overrides, indexClose) => {
    const result = evaluatePractice(
      input(breakout(502), overrides, indexClose),
    );

    expect(result?.signal).toBeUndefined();
    expect(failed(result)).toEqual([id]);
  });

  it('P2: a missing candle since the open', () => {
    const base = input([...flat(9), ...breakout(502).slice(-3)]);
    const window = base.window.filter((_, i) => i !== 7);

    expect(failed(evaluatePractice({ ...base, window }))).toContain('P2');
  });

  it('keeps every safety gate', () => {
    const { gates } = exampleOneInput();
    const run = (change: Partial<typeof gates>) =>
      evaluatePractice(
        input(breakout(502), { gates: { ...gates, ...change } }),
      );

    expect(failed(run({ killSwitch: true }))).toEqual(['G1']);
    expect(failed(run({ feed: undefined }))).toEqual(['G2']);
    expect(failed(run({ tradesToday: 5 }))).toEqual(['G6']);
    expect(failed(run({ niftyShockActive: true }))).toEqual(['G8']);
    expect(run({ killSwitch: true })?.evaluation.layer).toBe(0);
  });

  it.each<[string, Partial<PracticeInput>]>([
    ['already traded today', { taken: true }],
    ['a live order or position', { machineState: 'IN_POSITION' }],
    ['a cooldown', { machineState: 'COOLDOWN' }],
    ['no levels', { levels: undefined }],
    ['no regime yet', { regime: undefined }],
  ])('does nothing with %s', (_, overrides) => {
    expect(evaluatePractice(input(breakout(502), overrides))).toBeUndefined();
  });

  it('ignores a candle with missing ticks', () => {
    const base = input(breakout(502));
    const snapshot = { ...base.snapshot, dirty: true };

    expect(evaluatePractice({ ...base, snapshot })).toBeUndefined();
  });

  it('never changes its input', () => {
    const base = input(breakout(502));
    deepFreeze(base.window);

    expect(() => evaluatePractice(base)).not.toThrow();
  });
});
