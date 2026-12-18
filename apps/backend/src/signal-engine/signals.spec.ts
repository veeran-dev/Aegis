import {
  breakoutInput,
  exampleOneInput,
  mirrorInput,
  orbInput,
  requireLevels,
} from '../../test/factories/signals';
import { evaluateStock, type EvaluationInput } from './evaluate';

const flags = (r: ReturnType<typeof evaluateStock>) =>
  r.evaluation.results.map((x) => [x.id, x.passed]);

describe('scenario: ORB long (rules A1-A6)', () => {
  it('builds the full signal: entry, stop, targets, validity', () => {
    const { signal, evaluation } = evaluateStock(orbInput());

    expect(evaluation.setupTried).toEqual(['LEVEL_BREAKOUT', 'ORB']);
    expect(signal).toMatchObject({
      setup: 'ORB',
      side: 'BUY',
      entryType: 'STOP',
      entry: 503.25,
      stopLoss: 501.3, // max(ORL 497, candle low 501.60) - buffer 0.30
      riskPerShare: 1.95,
      t1: 505.2,
      t2: 507.15, // 2R: the next level (510) is further away
    });
    expect(signal?.validUntil.toISOString()).toBe('2026-12-17T04:40:00.000Z'); // 10:10 IST
  });
});

describe('scenario: level breakout long, RETEST mode (rules B1-B7)', () => {
  it('places a LIMIT at L + 0.1 ATR5 valid for 3 candles with the stop at L - 0.5 ATR5', () => {
    const { signal, evaluation } = evaluateStock(breakoutInput());

    expect(evaluation.setupTried).toEqual(['LEVEL_BREAKOUT']);
    expect(signal).toMatchObject({
      setup: 'LEVEL_BREAKOUT',
      side: 'BUY',
      entryType: 'LIMIT',
      entry: 506.1,
      stopLoss: 504.3,
      riskPerShare: 1.8,
      t1: 507.9,
      t2: 509.7,
    });
    expect(signal?.validUntil.toISOString()).toBe('2026-12-17T06:15:00.000Z'); // 11:45 IST
  });

  it('is not tried in the lunch window, where only the pullback may fire', () => {
    const input = breakoutInput();
    const candle = {
      ...input.snapshot,
      ts: new Date('2026-12-17T07:00:00.000Z'),
    }; // 12:30 IST

    const { evaluation } = evaluateStock({
      ...input,
      snapshot: candle,
      window: [input.window[0], candle],
    });

    expect(evaluation.setupTried).toEqual(['VWAP_PULLBACK']);
  });
});

describe('setup priority (rules section 11)', () => {
  it('LEVEL_BREAKOUT wins over ORB when both would fire on the same candle', () => {
    // ORB window 10:00 with a breakout candle that also clears PDH 505.8
    const input = orbInput();
    const earlier = {
      ...input.snapshot,
      ts: new Date(input.snapshot.ts.getTime() - 5 * 60_000),
      high: 505.6,
      close: 504,
      open: 503,
      low: 502.5,
    };
    const candle = {
      ...input.snapshot,
      open: 504.8,
      high: 506.8,
      low: 504.6,
      close: 506.5,
      candleBodyPct: 0.77,
      volRatio: 2,
      ema9: 505,
      ema20: 503,
    };
    const levels = {
      ...requireLevels(input),
      orh: 505,
      orl: 500,
      orSize: 5,
      zones: [488, 505.8, 515],
    };

    const { signal } = evaluateStock({
      ...input,
      snapshot: candle,
      window: [earlier, candle],
      levels,
    });

    // 10:00 is before the breakout window opens (09:45 is fine) -> both eligible
    expect(signal?.setup).toBe('LEVEL_BREAKOUT');
  });
});

describe('SHORT is the exact mirror of LONG (rules section 6)', () => {
  const longs: Array<[string, () => EvaluationInput]> = [
    ['VWAP pullback (Example 1)', exampleOneInput],
    ['ORB', orbInput],
    ['level breakout', breakoutInput],
  ];

  it.each(longs)('%s: same rule outcomes, mirrored prices', (_name, make) => {
    const long = evaluateStock(make());
    const short = evaluateStock(mirrorInput(make()));

    expect(short.evaluation.outcome).toBe('SIGNAL');
    expect(flags(short)).toEqual(flags(long));
    expect(short.signal).toMatchObject({
      side: 'SELL',
      setup: long.signal?.setup,
      entryType: long.signal?.entryType,
      entry: 2_000 - (long.signal?.entry ?? 0),
      stopLoss: 2_000 - (long.signal?.stopLoss ?? 0),
      riskPerShare: long.signal?.riskPerShare,
      t1: 2_000 - (long.signal?.t1 ?? 0),
      t2: 2_000 - (long.signal?.t2 ?? 0),
    });
    expect(short.score).toBeCloseTo(long.score ?? 0, 9);
  });

  it('a mirrored skip is skipped for the same reason', () => {
    const base = exampleOneInput({ newsScore: -0.4 });

    const long = evaluateStock(base);
    const short = evaluateStock(mirrorInput(base));

    expect(short.evaluation.reason).toBe(long.evaluation.reason);
    expect(short.evaluation.layer).toBe(long.evaluation.layer);
  });
});
