import { scannerConfig, watchCount } from '../config/scanner';
import type { DailyCandle } from '../types/candle';
import { rules } from '../config/rules';
import type { ScanCandidate } from '../types/scanner';
import {
  buildCandidate,
  mostTraded,
  notADailyMover,
  selectWatchlist,
  type CandidateInput,
} from './rank';

/** `days` daily candles ending yesterday; the last one has `lastVolume`. */
function daily(
  symbol: string,
  options: {
    close?: number;
    rangePct?: number;
    volume?: number;
    lastVolume?: number;
    days?: number;
  } = {},
): DailyCandle[] {
  const { close = 1000, rangePct = 2, volume = 1_000_000, days = 20 } = options;
  const lastVolume = options.lastVolume ?? volume;
  return Array.from({ length: days }, (_, i) => ({
    symbol,
    tradeDate: `2026-11-${String(i + 1).padStart(2, '0')}`,
    open: close,
    high: close * (1 + rangePct / 200),
    low: close * (1 - rangePct / 200),
    close,
    volume: i === days - 1 ? lastVolume : volume,
  }));
}

function input(
  symbol: string,
  overrides: Partial<CandidateInput> = {},
): CandidateInput {
  return {
    symbol,
    daily: daily(symbol),
    newsScore: 0,
    restricted: false,
    fundamentalTier: 'UNSCORED',
    ...overrides,
  };
}

describe('buildCandidate', () => {
  it('measures relative volume, average range, gap and imbalance', () => {
    const c = buildCandidate(
      input('NSE:TCS', {
        daily: daily('NSE:TCS', { volume: 1_000_000, lastVolume: 2_900_000 }),
        preOpen: { lastPrice: 1010, buyQty: 300, sellQty: 100 },
      }),
    );
    // avg of 19 x 1.0M and 1 x 2.9M = 1.095M; 2.9 / 1.095
    expect(c.relVolume).toBeCloseTo(2.648, 3);
    expect(c.avgRangePct).toBeCloseTo(2, 6);
    expect(c.gapPct).toBeCloseTo(1, 6);
    expect(c.imbalance).toBeCloseTo(0.5, 6);
    expect(c.excludedReason).toBeUndefined();
  });

  it.each([
    [
      'too little history',
      { daily: daily('X', { days: 5 }) },
      'only 5 daily candles',
    ],
    ['ASM/GSM', { restricted: true }, 'in ASM/GSM list'],
    [
      'fundamentals',
      { fundamentalTier: 'EXCLUDE' as const },
      'fundamentals EXCLUDE',
    ],
    ['penny stock', { daily: daily('X', { close: 50 }) }, 'price below 100'],
    [
      'quiet stock',
      { daily: daily('X', { rangePct: 0.6 }) },
      'average range 0.60% below 1%',
    ],
    [
      'a split or bonus day',
      { corporateAction: 'BONUS 2:1' },
      'ex-date today: BONUS 2:1',
    ],
    [
      'history not adjusted for a split',
      { preOpen: { lastPrice: 50, prevClose: 50 } },
      "stored close 1000 differs from the exchange's by 1900.0%: history not adjusted",
    ],
    [
      'a price step wider than the spread limit',
      { daily: daily('X', { close: 2735 }), tickSize: 5 },
      'price step 0.183% above the 0.1% spread limit',
    ],
    [
      'a range too small for the smallest target',
      { minimumMove: { stopPct: 0.71, targetPct: 1.07 } },
      'average range 2.00% below 2x the smallest target (1.07%)',
    ],
    ['event gap', { preOpen: { lastPrice: 1070 } }, 'gap 7.00% beyond 5%'],
  ])('excludes a stock for %s', (_name, overrides, reason) => {
    expect(buildCandidate(input('X', overrides)).excludedReason).toBe(reason);
  });

  it('keeps a stock exactly at the price-step, range and close limits', () => {
    const c = buildCandidate(
      input('X', {
        tickSize: 1, // 0.1% of 1000
        minimumMove: { stopPct: 0.66, targetPct: 0.99 },
        preOpen: { lastPrice: 1000, prevClose: 1000 / 1.04 },
      }),
    );
    expect(c.excludedReason).toBeUndefined();
  });

  it('keeps a stock with no pre-open quote (gap unknown)', () => {
    const c = buildCandidate(input('X'));
    expect(c.gapPct).toBeUndefined();
    expect(c.excludedReason).toBeUndefined();
  });
});

describe('selectWatchlist', () => {
  const candidate = (
    symbol: string,
    fields: Partial<ScanCandidate>,
  ): ScanCandidate => ({
    symbol,
    newsScore: 0,
    fundamentalTier: 'UNSCORED',
    score: 0,
    selected: false,
    relVolume: 1,
    avgRangePct: 2,
    ...fields,
  });

  it('ranks by the weighted score and selects the top N', () => {
    const config = { ...scannerConfig, topN: 2 };
    const { selected, candidates } = selectWatchlist(
      [
        candidate('NSE:A', { relVolume: 3, gapPct: 2, avgRangePct: 3 }),
        candidate('NSE:B', { relVolume: 1, gapPct: 0, avgRangePct: 1.5 }),
        candidate('NSE:C', { relVolume: 2, gapPct: -1, avgRangePct: 2 }),
      ],
      config,
    );
    expect(selected).toEqual(['NSE:A', 'NSE:C']);
    expect(candidates.find((c) => c.symbol === 'NSE:B')).toMatchObject({
      rank: 3,
      selected: false,
      skippedReason: 'outside top 2',
    });
    // A is best on every measure: all three scaled to 1, no news.
    expect(candidates[0].score).toBeCloseTo(0.8, 6);
  });

  it('caps selections per sector and fills with the next best', () => {
    const config = { ...scannerConfig, topN: 3, maxPerSector: 2 };
    const { selected, candidates } = selectWatchlist(
      [
        candidate('NSE:HDFCBANK', { sector: 'BANK', relVolume: 3 }),
        candidate('NSE:ICICIBANK', { sector: 'BANK', relVolume: 2.9 }),
        candidate('NSE:SBIN', { sector: 'BANK', relVolume: 2.8 }),
        candidate('NSE:TCS', { sector: 'IT', relVolume: 1 }),
      ],
      config,
    );
    expect(selected).toEqual(['NSE:HDFCBANK', 'NSE:ICICIBANK', 'NSE:TCS']);
    expect(candidates.find((c) => c.symbol === 'NSE:SBIN')?.skippedReason).toBe(
      'sector BANK already has 2',
    );
  });

  it('caps selections per business group across sectors', () => {
    const config = {
      ...scannerConfig,
      topN: 3,
      maxPerSector: 3,
      maxPerGroup: 2,
    };
    const { selected, candidates } = selectWatchlist(
      [
        candidate('NSE:ADANIENT', {
          sector: 'METALS',
          group: 'ADANI',
          relVolume: 3,
        }),
        candidate('NSE:ADANIENSOL', {
          sector: 'POWER',
          group: 'ADANI',
          relVolume: 2.9,
        }),
        candidate('NSE:AMBUJACEM', {
          sector: 'CEMENT',
          group: 'ADANI',
          relVolume: 2.8,
        }),
        candidate('NSE:HAL', { sector: 'CAPITAL GOODS', relVolume: 1 }),
      ],
      config,
    );
    expect(selected).toEqual(['NSE:ADANIENT', 'NSE:ADANIENSOL', 'NSE:HAL']);
    expect(
      candidates.find((c) => c.symbol === 'NSE:AMBUJACEM')?.skippedReason,
    ).toBe('group ADANI already has 2');
  });

  it('the sector cap is checked before the group cap', () => {
    const config = {
      ...scannerConfig,
      topN: 2,
      maxPerSector: 1,
      maxPerGroup: 1,
    };
    const { selected } = selectWatchlist(
      [
        candidate('NSE:ADANIPOWER', {
          sector: 'POWER',
          group: 'ADANI',
          relVolume: 3,
        }),
        candidate('NSE:ADANIGREEN', {
          sector: 'POWER',
          group: 'ADANI',
          relVolume: 2.9,
        }),
        candidate('NSE:NTPC', { sector: 'POWER', relVolume: 2 }),
        candidate('NSE:TCS', { sector: 'IT', relVolume: 1 }),
      ],
      config,
    );
    // ADANIGREEN fails the sector cap first; NTPC also POWER: TCS fills.
    expect(selected).toEqual(['NSE:ADANIPOWER', 'NSE:TCS']);
  });

  it('defaults: 20 picks, at most 3 per sector and 2 per group', () => {
    expect(scannerConfig.topN).toBe(20);
    expect(scannerConfig.maxPerSector).toBe(3);
    expect(scannerConfig.maxPerGroup).toBe(2);
  });

  it('adds news strength and discounts CAUTION fundamentals', () => {
    const { candidates } = selectWatchlist([
      candidate('NSE:A', { newsScore: -0.8 }),
      candidate('NSE:B', { newsScore: 0, fundamentalTier: 'CAUTION' }),
    ]);
    const a = candidates.find((c) => c.symbol === 'NSE:A');
    const b = candidates.find((c) => c.symbol === 'NSE:B');
    // Equal measures scale to 0.5: 0.35*0.5 + 0.2*0.5 = 0.275; gap unknown = 0.
    expect(a?.score).toBeCloseTo(0.275 + 0.2 * 0.8, 6);
    expect(b?.score).toBeCloseTo(0.275 * 0.8, 6);
  });

  it('breaks ties by symbol so replays are deterministic', () => {
    const { selected } = selectWatchlist(
      [candidate('NSE:Z', {}), candidate('NSE:A', {})],
      { ...scannerConfig, topN: 1 },
    );
    expect(selected).toEqual(['NSE:A']);
  });

  it('never selects excluded stocks and lists them with score 0', () => {
    const { selected, candidates } = selectWatchlist([
      candidate('NSE:A', { excludedReason: 'in ASM/GSM list', relVolume: 9 }),
      candidate('NSE:B', {}),
    ]);
    expect(selected).toEqual(['NSE:B']);
    expect(candidates.find((c) => c.symbol === 'NSE:A')).toMatchObject({
      score: 0,
      selected: false,
      excludedReason: 'in ASM/GSM list',
    });
  });
});

describe('mostTraded', () => {
  const stocks = [
    { symbol: 'NSE:SMALL', daily: daily('NSE:SMALL', { volume: 10 }) },
    { symbol: 'NSE:BIG', daily: daily('NSE:BIG', { volume: 1000 }) },
    { symbol: 'NSE:EMPTY', daily: [] },
    { symbol: 'NSE:MID', daily: daily('NSE:MID', { volume: 100 }) },
  ];

  it('keeps the highest average turnover, in the order given', () => {
    expect(mostTraded(stocks, 2, 20)).toEqual(['NSE:BIG', 'NSE:MID']);
    expect(mostTraded([...stocks].reverse(), 2, 20)).toEqual([
      'NSE:MID',
      'NSE:BIG',
    ]);
  });

  it('counts turnover (price x volume), not shares', () => {
    const cheap = {
      symbol: 'NSE:CHEAP',
      daily: daily('NSE:CHEAP', { close: 10, volume: 5000 }),
    };
    expect(mostTraded([cheap, stocks[1]], 1, 20)).toEqual(['NSE:BIG']);
  });

  it('puts stocks without candles last and keeps all when asked for more', () => {
    expect(mostTraded(stocks, 3, 20)).not.toContain('NSE:EMPTY');
    expect(mostTraded(stocks, 9, 20)).toHaveLength(4);
  });

  it('uses only the last `days` candles', () => {
    const faded = {
      symbol: 'NSE:FADED',
      daily: daily('NSE:FADED', { volume: 9000, lastVolume: 1 }),
    };
    expect(mostTraded([faded, stocks[1]], 1, 1)).toEqual(['NSE:BIG']);
  });
});

describe('watchCount', () => {
  const watched = (symbol: string) =>
    buildCandidate(input(symbol, { daily: daily(symbol, { rangePct: 4 }) }));

  it('is 20 until widerWatch is switched on, then 40', () => {
    expect(watchCount()).toBe(20);
    const widerWatch = { ...scannerConfig.widerWatch, enabled: true };
    expect(watchCount({ ...scannerConfig, widerWatch })).toBe(40);
    expect(
      selectWatchlist([watched('NSE:A'), watched('NSE:B')], {
        ...scannerConfig,
        topN: 1,
        widerWatch: { ...widerWatch, topN: 2 },
      }).selected,
    ).toHaveLength(2);
  });
});

describe('daily movers', () => {
  const rule = rules.dailyMovers;
  /** `good` days of 2% with ₹100 crore, then `poor` ones. */
  const mixed = (good: number, poor: Parameters<typeof daily>[1]) => [
    ...daily('X', { days: good }),
    ...daily('X', { days: rule.days - good, ...poor }),
  ];

  it('needs 8 good days of the last 10', () => {
    expect(notADailyMover(mixed(8, { rangePct: 1 }), rule)).toBeUndefined();
    expect(notADailyMover(mixed(7, { rangePct: 1 }), rule)).toBe(
      'moved 1.5% with ₹100 crore traded on only 7 of the last 10 days, needs 8',
    );
  });

  it('counts range and turnover on the same day, at the limit included', () => {
    expect(
      notADailyMover(daily('X', { rangePct: 1.5 }), {
        ...rule,
        minRangePct: 1.499,
      }),
    ).toBeUndefined();
    expect(notADailyMover(daily('X', { volume: 1_000_000 }), rule)).toBe(
      undefined,
    );
    expect(notADailyMover(daily('X', { volume: 999_999 }), rule)).toContain(
      'only 0',
    );
    expect(notADailyMover([], rule)).toContain('only 0 of the last 0 days');
  });

  it('refuses a stock whose average comes from a few wild days', () => {
    const wild = [
      ...daily('X', { days: 7, rangePct: 1 }),
      ...daily('X', { days: 3, rangePct: 8 }),
    ];
    const run = (movers: boolean) =>
      buildCandidate(
        input('X', {
          daily: wild,
          ...(movers ? { dailyMovers: { ...rule, enabled: true } } : {}),
        }),
      ).excludedReason;
    expect(run(false)).toBeUndefined();
    expect(run(true)).toContain('on only 3 of the last 10 days');
  });
});
