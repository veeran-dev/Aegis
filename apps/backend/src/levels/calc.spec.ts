import type { DailyCandle } from '../types/candle';
import { candle5m } from '../../test/factories/candle';
import {
  InsufficientDataError,
  applyOpeningRange,
  atrWilder,
  buildLevelsSnapshot,
  computePivots,
  dailyTrendOf,
  dayTypeFromCpr,
  emaLastTwo,
  findSwings,
  mergeZones,
} from './calc';

function daily(
  count: number,
  make: (i: number) => Partial<DailyCandle>,
): DailyCandle[] {
  return Array.from({ length: count }, (_, i) => ({
    symbol: 'NSE:TCS',
    tradeDate: `2026-11-${String(i + 1).padStart(2, '0')}`,
    open: 100,
    high: 110,
    low: 100,
    close: 105,
    volume: 1_000,
    ...make(i),
  }));
}

describe('computePivots (hand-calculated)', () => {
  // H=110 L=100 C=102: P=104, BC=105, TC=2*104-105=103
  it.each([
    ['pivot', 104],
    ['bc', 105],
    ['tc', 103],
    ['r1', 108], // 2P - L
    ['s1', 98], // 2P - H
    ['r2', 114], // P + (H - L)
    ['s2', 94], // P - (H - L)
  ] as const)('%s', (field, expected) => {
    expect(computePivots(110, 100, 102)[field]).toBeCloseTo(expected, 10);
  });

  it('computes the CPR width as a percentage of the pivot', () => {
    expect(computePivots(110, 100, 102).cprWidthPct).toBeCloseTo(
      (2 / 104) * 100,
      10,
    );
  });

  it('collapses the CPR to zero width when the close is the midpoint', () => {
    expect(computePivots(110, 100, 105).cprWidthPct).toBeCloseTo(0, 10);
  });
});

describe('buildLevelsSnapshot with what-if CPR widths', () => {
  it('uses the given widths for the day type', () => {
    const daily = Array.from({ length: 30 }, (_, i) => ({
      symbol: 'NSE:TCS',
      tradeDate: `2026-11-${String(i + 1).padStart(2, '0')}`,
      open: 100,
      high: 102,
      low: 98,
      close: 101.5,
      volume: 1_000,
    }));
    const input = {
      symbol: 'NSE:TCS',
      tradeDate: '2026-12-01',
      daily,
      atr5: 1,
    };
    const { cprWidthPct, dayType } = buildLevelsSnapshot(input);
    expect(cprWidthPct).toBeGreaterThan(0.75);
    expect(dayType).toBe('RANGE_LIKELY');
    expect(
      buildLevelsSnapshot(input, undefined, { narrowPct: 5, widePct: 9 })
        .dayType,
    ).toBe('TREND_LIKELY');
  });
});

describe('dayTypeFromCpr (boundaries)', () => {
  it.each([
    [0.249, 'TREND_LIKELY'],
    [0.25, 'NORMAL'],
    [0.75, 'NORMAL'],
    [0.751, 'RANGE_LIKELY'],
  ] as const)('width %s%% is %s', (width, expected) => {
    expect(dayTypeFromCpr(width)).toBe(expected);
  });
});

describe('findSwings', () => {
  const highs = [10, 11, 15, 12, 11, 13, 20, 14, 12];
  const bars = highs.map((high) => ({ high, low: high - 5, close: high }));

  it('finds highs and lows that beat two days on each side, sorted', () => {
    // highs at index 2 (15) and 6 (20); lows 5 below them are not swing lows
    // because their neighbours have lower lows. Index 4 (11) is a swing low (6).
    expect(findSwings(bars, 2)).toEqual({ highs: [15, 20], lows: [6] });
  });

  it('ignores the first and last `span` days and equal values', () => {
    const flat = Array.from({ length: 9 }, () => ({
      high: 10,
      low: 5,
      close: 7,
    }));

    expect(findSwings(flat, 2)).toEqual({ highs: [], lows: [] });
    expect(findSwings(bars.slice(0, 4), 2)).toEqual({ highs: [], lows: [] });
  });
});

describe('mergeZones', () => {
  it('merges consecutive levels closer than the threshold into their average', () => {
    expect(mergeZones([105, 100, 100.2, 100.4, 101], 0.5)).toEqual([
      100.2, 101, 105,
    ]);
  });

  it('keeps levels exactly at the threshold apart and removes duplicates', () => {
    expect(mergeZones([100, 100, 100.5, 102], 0.5)).toEqual([100, 100.5, 102]);
  });
});

describe('indicators over daily candles', () => {
  it('atrWilder is undefined until the period is covered', () => {
    const bars = daily(5, () => ({}));

    expect(atrWilder(bars, 14)).toBeUndefined();
    expect(
      atrWilder(
        daily(14, () => ({})),
        14,
      ),
    ).toBeCloseTo(10, 10);
  });

  it('emaLastTwo needs period + 1 values', () => {
    expect(emaLastTwo([1, 2, 3], 3)).toBeUndefined();
    expect(emaLastTwo([5, 5, 5, 5], 3)).toEqual({ last: 5, previous: 5 });
  });

  it.each([
    [106, { last: 105, previous: 104 }, 'UP'],
    [104, { last: 105, previous: 106 }, 'DOWN'],
    [106, { last: 105, previous: 106 }, 'FLAT'], // above EMA but EMA falling
    [105, { last: 105, previous: 104 }, 'FLAT'], // on the EMA
  ] as const)('dailyTrendOf close %s %j is %s', (close, ema, expected) => {
    expect(dailyTrendOf(close, ema)).toBe(expected);
  });
});

describe('buildLevelsSnapshot', () => {
  it('builds a flat-market snapshot with hand-calculated values', () => {
    // 25 identical days H=110 L=100 C=105: P=BC=TC=105, ATR=10, EMA20=105
    const snapshot = buildLevelsSnapshot({
      symbol: 'NSE:TCS',
      tradeDate: '2026-12-17',
      daily: daily(25, () => ({})),
      atr5: 2,
    });

    expect(snapshot).toMatchObject({
      pdh: 110,
      pdl: 100,
      pdc: 105,
      pivot: 105,
      tc: 105,
      bc: 105,
      cprWidthPct: 0,
      r1: 110,
      s1: 100,
      r2: 115,
      s2: 95,
      atrDaily: 10,
      atr5: 2,
      dailyEma20: 105,
      dailyTrend: 'FLAT',
      dayType: 'TREND_LIKELY',
      dailySwings: [],
      swingHighs: [],
      swingLows: [],
      zones: [95, 100, 105, 110, 115],
    });
    expect(snapshot.orh).toBeUndefined();
  });

  it('detects an up trend and merges nearby levels into zones', () => {
    // closes 100..124, highs +1, lows -1: last day H=125 L=123 C=124
    const rising = daily(25, (i) => ({
      close: 100 + i,
      high: 101 + i,
      low: 99 + i,
    }));

    const snapshot = buildLevelsSnapshot({
      symbol: 'NSE:TCS',
      tradeDate: '2026-12-17',
      daily: rising,
      atr5: 8, // threshold 2: 122, 123, 124, 125, 126 chain-merge
    });

    expect(snapshot).toMatchObject({
      pdh: 125,
      pdl: 123,
      pdc: 124,
      pivot: 124,
      r1: 125,
      s1: 123,
      r2: 126,
      s2: 122,
      atrDaily: 2,
      dailyTrend: 'UP',
    });
    expect(snapshot.zones).toEqual([124]);
  });

  it('fails loudly instead of guessing when data is missing', () => {
    expect(() =>
      buildLevelsSnapshot({
        symbol: 'NSE:TCS',
        tradeDate: '2026-12-17',
        daily: daily(24, () => ({})),
        atr5: 2,
      }),
    ).toThrow(InsufficientDataError);
    expect(() =>
      buildLevelsSnapshot({
        symbol: 'NSE:TCS',
        tradeDate: '2026-12-17',
        daily: daily(25, () => ({})),
        atr5: Number.NaN,
      }),
    ).toThrow(/no usable 5m ATR/);
  });
});

describe('applyOpeningRange', () => {
  const base = buildLevelsSnapshot({
    symbol: 'NSE:TCS',
    tradeDate: '2026-12-17',
    daily: daily(25, () => ({ close: 100, high: 101, low: 99 })),
    atr5: 2,
  });
  const opening = [
    candle5m('09:15', { open: 100.5, high: 101, low: 99 }),
    candle5m('09:20', { high: 103, low: 99.5 }),
    candle5m('09:25', { high: 102, low: 98 }),
  ];

  it('adds ORH/ORL/size and the gap from the first candle open', () => {
    const updated = applyOpeningRange(base, opening);

    expect(updated).toMatchObject({
      orh: 103,
      orl: 98,
      orSize: 5,
      gapPct: 0.5,
    });
    expect(updated.zones).toContain(103);
    expect(updated.zones).toContain(98);
    expect(base.orh).toBeUndefined(); // input is not mutated
  });

  it('requires exactly the three opening candles', () => {
    expect(() => applyOpeningRange(base, opening.slice(0, 2))).toThrow(
      InsufficientDataError,
    );
  });
});
