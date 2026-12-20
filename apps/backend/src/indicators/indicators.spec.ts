import {
  ADX as RefAdx,
  ATR as RefAtr,
  EMA as RefEma,
  RSI as RefRsi,
  SMA as RefSma,
  setConfig,
} from 'technicalindicators';
import { candle5m } from '../../test/factories/candle';
import { Atr } from './atr';
import { Adx } from './adx';
import { Ema } from './ema';
import { IndicatorSet } from './indicatorSet';
import { Rsi } from './rsi';
import { VolumeSma } from './volume';
import { SessionVwap } from './vwap';
import type { Candle } from '../types/candle';

// The reference library rounds to 2 decimals by default.
setConfig('precision', 12);

/** Deterministic pseudo-random walk (LCG), so the suite never flakes. */
function walk(count: number): Candle[] {
  let seed = 42;
  const next = () => {
    seed = (seed * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return seed / 4_294_967_296;
  };
  const candles: Candle[] = [];
  let price = 100;
  for (let i = 0; i < count; i += 1) {
    const open = price;
    const close = open + (next() - 0.5) * 2;
    const high = Math.max(open, close) + next() * 0.6;
    const low = Math.min(open, close) - next() * 0.6;
    const minutes = 9 * 60 + 15 + i * 5;
    const day = 17 + Math.floor(minutes / (24 * 60));
    const inDay = minutes % (24 * 60);
    const at = `${String(Math.floor(inDay / 60)).padStart(2, '0')}:${String(
      inDay % 60,
    ).padStart(2, '0')}`;
    const base = candle5m(at);
    candles.push({
      ...base,
      start: new Date(base.start.getTime() + (day - 17) * 86_400_000),
      end: new Date(base.end.getTime() + (day - 17) * 86_400_000),
      open,
      high,
      low,
      close,
      volume: Math.round(1_000 + next() * 4_000),
    });
    price = close;
  }
  return candles;
}

const SERIES = walk(400);
const closes = SERIES.map((c) => c.close);
const TOLERANCE = 1e-6;

describe('indicators vs technicalindicators reference', () => {
  it('EMA 9 and 20 match after the SMA seed', () => {
    for (const period of [9, 20]) {
      const ema = new Ema(period);
      const actual = closes.map((close) => {
        ema.update(close);
        return ema.value();
      });
      const expected = RefEma.calculate({ period, values: closes });

      expected.forEach((value, i) => {
        expect(Math.abs(actual[i + period - 1] - value)).toBeLessThan(
          TOLERANCE,
        );
      });
      expect(Number.isNaN(actual[period - 2])).toBe(true);
    }
  });

  it('RSI 14 (Wilder) matches (the library rounds to 2 decimals)', () => {
    const rsi = new Rsi(14);
    const actual = closes.map((close) => {
      rsi.update(close);
      return rsi.value();
    });
    const expected = RefRsi.calculate({ period: 14, values: closes });

    expected.forEach((value, i) => {
      expect(Math.abs(actual[i + 14] - value)).toBeLessThanOrEqual(
        0.005 + 1e-9,
      );
    });
    expect(Number.isNaN(actual[13])).toBe(true);
  });

  it('ATR 14 (Wilder) converges to the reference once the seed difference decays', () => {
    // The library skips the first bar's true range, so the two seeds differ by
    // one bar; Wilder smoothing shrinks that difference by (13/14) per bar.
    const atr = new Atr(14);
    const actual = SERIES.map((candle) => {
      atr.update(candle);
      return atr.value();
    });
    const expected = RefAtr.calculate({
      period: 14,
      high: SERIES.map((c) => c.high),
      low: SERIES.map((c) => c.low),
      close: closes,
    });

    // expected[j] belongs to bar j + 14
    expected.forEach((value, j) => {
      const bar = j + 14;
      if (bar >= 300) {
        expect(Math.abs(actual[bar] - value)).toBeLessThan(TOLERANCE);
      }
    });
  });

  it('ADX 14 (Wilder) converges to the reference once the seed difference decays', () => {
    const adx = new Adx(14);
    const actual = SERIES.map((candle) => {
      adx.update(candle);
      return adx.value();
    });
    const expected = RefAdx.calculate({
      period: 14,
      high: SERIES.map((c) => c.high),
      low: SERIES.map((c) => c.low),
      close: closes,
    });
    const actualLast = actual.at(-1);
    const expectedLast = expected.at(-1)?.adx;

    expect(adx.isReady()).toBe(true);
    if (actualLast === undefined || expectedLast === undefined) {
      throw new Error('ADX reference series did not produce a final ADX value');
    }
    expect(Math.abs(actualLast - expectedLast)).toBeLessThan(TOLERANCE);
  });

  it('volume SMA 20 matches', () => {
    const sma = new VolumeSma(20);
    const volumes = SERIES.map((c) => c.volume);
    const actual = volumes.map((v) => {
      sma.update(v);
      return sma.value();
    });
    const expected = RefSma.calculate({ period: 20, values: volumes });

    expected.forEach((value, i) => {
      expect(Math.abs(actual[i + 19] - value)).toBeLessThan(TOLERANCE);
    });
  });
});

describe('indicator edge cases', () => {
  it('RSI is 100 when there are no losses and 0 when there are no gains', () => {
    const up = new Rsi(3);
    [1, 2, 3, 4, 5].forEach((c) => up.update(c));
    const down = new Rsi(3);
    [5, 4, 3, 2, 1].forEach((c) => down.update(c));

    expect(up.value()).toBe(100);
    expect(down.value()).toBe(0);
  });

  it('RSI matches a hand-calculated Wilder example', () => {
    const rsi = new Rsi(3);
    const values = [10, 11, 10.5, 11.5, 12].map((close) => {
      rsi.update(close);
      return rsi.value();
    });

    // gains 1, 0, 1 / losses 0, 0.5, 0 -> RS 4 -> 80
    expect(values[3]).toBeCloseTo(80, 10);
    // next gain 0.5: avgGain (2/3*2+0.5)/3, avgLoss (1/6*2)/3 -> RS 5.5
    expect(values[4]).toBeCloseTo(100 - 100 / 6.5, 10);
  });

  it('ATR matches a hand-calculated example (first true range is high - low)', () => {
    const atr = new Atr(3);
    const bars = [
      { high: 10, low: 9, close: 9.5 },
      { high: 11, low: 9.5, close: 10.5 },
      { high: 12.5, low: 11, close: 12 },
      { high: 13, low: 11.5, close: 12.5 },
    ];

    const values = bars.map((bar) => {
      atr.update(bar);
      return atr.value();
    });

    // true ranges 1, 1.5, 2, 1.5 -> seed (1 + 1.5 + 2) / 3, then Wilder
    expect(values[2]).toBeCloseTo(1.5, 12);
    expect(values[3]).toBeCloseTo((1.5 * 2 + 1.5) / 3, 12);
  });

  it('EMA with period 1 follows the input', () => {
    const ema = new Ema(1);
    ema.update(5);
    ema.update(7);

    expect(ema.value()).toBe(7);
  });

  it.each([0, -1, 1.5])('rejects the invalid period %s', (period) => {
    expect(() => new Ema(period)).toThrow(RangeError);
    expect(() => new Rsi(period)).toThrow(RangeError);
    expect(() => new Atr(period)).toThrow(RangeError);
    expect(() => new Adx(period)).toThrow(RangeError);
    expect(() => new VolumeSma(period)).toThrow(RangeError);
  });
});

describe('SessionVwap', () => {
  it('is cumulative price x volume over volume and resets each IST day', () => {
    const vwap = new SessionVwap();
    const day1 = candle5m('09:15', { volume: 10, vwapNumerator: 1_000 });
    const day1b = candle5m('09:20', { volume: 30, vwapNumerator: 3_300 });
    const day2 = {
      ...candle5m('09:15', { volume: 5, vwapNumerator: 600 }),
      start: new Date('2026-12-18T09:15:00.000+05:30'),
    };

    vwap.update(day1);
    vwap.update(day1b);
    expect(vwap.value()).toBeCloseTo(4_300 / 40, 10);

    vwap.update(day2);
    expect(vwap.value()).toBeCloseTo(120, 10);
  });

  it('falls back to the mean typical price for instruments without volume', () => {
    const vwap = new SessionVwap();
    vwap.update(
      candle5m('09:15', {
        high: 102,
        low: 98,
        close: 100,
        volume: 0,
        vwapNumerator: 0,
      }),
    );
    vwap.update(
      candle5m('09:20', {
        high: 106,
        low: 100,
        close: 103,
        volume: 0,
        vwapNumerator: 0,
      }),
    );

    expect(vwap.value()).toBeCloseTo((100 + 103) / 2, 10);
  });
});

describe('IndicatorSet', () => {
  it('keeps ADX warming independent of strategy indicator readiness', () => {
    const set = new IndicatorSet('NSE:TCS', '5m');

    const snapshots = SERIES.slice(0, 40).map((candle) => set.update(candle));

    expect(snapshots[18].ready).toBe(false);
    expect(snapshots[19].ready).toBe(true); // 20 candles: EMA20 and volume SMA20
    expect(snapshots.slice(19).every((s) => s.ready)).toBe(true);
    expect(Number.isNaN(snapshots[0].ema20)).toBe(true);
    expect(Number.isNaN(snapshots[19].adx14)).toBe(true);
  });

  it('computes body percentage, volume ratio and carries the dirty flag', () => {
    const set = new IndicatorSet('NSE:TCS', '5m');
    SERIES.slice(0, 25).forEach((candle) => set.update(candle));

    const snapshot = set.update({
      ...SERIES[25],
      open: 100,
      close: 103,
      high: 104,
      low: 99,
      volume: 5_000,
      dirty: true,
    });

    expect(snapshot.candleBodyPct).toBeCloseTo(3 / 5, 10);
    expect(snapshot.volRatio).toBeCloseTo(5_000 / snapshot.volSma20, 10);
    expect(snapshot.dirty).toBe(true);
    expect(snapshot.ts).toEqual(SERIES[25].end);
  });

  it('treats a zero-range candle as a body of 0', () => {
    const set = new IndicatorSet('NSE:TCS', '5m');

    const snapshot = set.update(
      candle5m('09:15', { open: 100, high: 100, low: 100, close: 100 }),
    );

    expect(snapshot.candleBodyPct).toBe(0);
  });

  it('is deterministic for the same sequence', () => {
    const run = () => {
      const set = new IndicatorSet('NSE:TCS', '5m');
      return JSON.stringify(SERIES.map((c) => set.update(c)));
    };

    expect(run()).toBe(run());
  });
});
