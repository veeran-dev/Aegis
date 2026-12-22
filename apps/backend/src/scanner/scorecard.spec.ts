import type { DailyCandle } from '../types/candle';
import {
  atr,
  buildScorecard,
  dayOutcome,
  formatScorecard,
  formatSummary,
  spearman,
  type ScorecardCandidate,
} from './scorecard';

const DATE = '2026-12-22';

/** 15 quiet days with a true range of 10, then the day itself. */
function history(
  symbol: string,
  day: { open: number; close: number },
): DailyCandle[] {
  const quiet = Array.from({ length: 15 }, (_, i) => ({
    symbol,
    tradeDate: `2026-12-${String(i + 1).padStart(2, '0')}`,
    open: 1000,
    high: 1005,
    low: 995,
    close: 1000,
    volume: 1,
  }));
  return [
    ...quiet,
    {
      symbol,
      tradeDate: DATE,
      open: day.open,
      high: Math.max(day.open, day.close) + 1,
      low: Math.min(day.open, day.close) - 1,
      close: day.close,
      volume: 1,
    },
  ];
}

const candidate = (
  symbol: string,
  fields: Partial<ScorecardCandidate> = {},
): ScorecardCandidate => ({
  symbol,
  selected: false,
  score: 0,
  newsScore: 0,
  ...fields,
});

describe('scanner scorecard', () => {
  it('ATR uses true range over the previous days', () => {
    expect(
      atr(history('NSE:A', { open: 1000, close: 1000 }).slice(0, -1)),
    ).toBe(10);
    expect(atr([])).toBeNaN();
  });

  it('measures a day as a move in ATRs and its direction against the index', () => {
    const outcome = dayOutcome(
      'NSE:A',
      DATE,
      history('NSE:A', { open: 1000, close: 970 }),
      -1,
    );
    expect(outcome).toMatchObject({ trendAtr: 3, withIndex: true });
    expect(outcome?.movePct).toBeCloseTo(-3, 6);
    // No candle for the day yet: not scored.
    expect(
      dayOutcome(
        'NSE:A',
        '2026-12-23',
        history('NSE:A', { open: 1, close: 1 }),
        -1,
      ),
    ).toBeUndefined();
  });

  it('Spearman: 1 for the same order, -1 for the reverse, NaN without variance', () => {
    expect(spearman([1, 2, 3, 4], [10, 20, 30, 40])).toBeCloseTo(1, 9);
    expect(spearman([1, 2, 3, 4], [40, 30, 20, 10])).toBeCloseTo(-1, 9);
    expect(spearman([1, 1, 1], [1, 2, 3])).toBeNaN();
  });

  it('scores picks against the day’s biggest movers and checks each factor', () => {
    const moves: Record<string, number> = {
      'NSE:A': -40, // 4 ATR, with a falling Nifty
      'NSE:B': -30,
      'NSE:C': 20, // against Nifty
      'NSE:D': -5,
      'NSE:E': -2,
    };
    const daily = new Map(
      Object.entries(moves).map(([s, m]) => [
        s,
        history(s, { open: 1000, close: 1000 + m }),
      ]),
    );
    const card = buildScorecard({
      date: DATE,
      // The scanner's relVolume ranks the movers perfectly; it picked A and D.
      candidates: [
        candidate('NSE:A', {
          selected: true,
          rank: 1,
          relVolume: 5,
          score: 0.9,
        }),
        candidate('NSE:B', {
          rank: 3,
          relVolume: 4,
          score: 0.5,
          skippedReason: 'sector X already has 3',
        }),
        candidate('NSE:C', { rank: 4, relVolume: 3, score: 0.4 }),
        candidate('NSE:D', {
          selected: true,
          rank: 2,
          relVolume: 2,
          score: 0.8,
        }),
        candidate('NSE:E', { relVolume: 1, excludedReason: 'in ASM/GSM list' }),
        candidate('NSE:NEW'),
      ],
      daily,
      indexDaily: history('NSE:NIFTY 50', { open: 26000, close: 25740 }),
    });

    expect(card.universe).toBe(5);
    expect(card.missingData).toEqual(['NSE:NEW']);
    expect(card.picks.map((p) => [p.symbol, p.moverRank])).toEqual([
      ['NSE:A', 1],
      ['NSE:D', 4],
    ]);
    expect(card.topMovers.map((p) => p.symbol)).toEqual(['NSE:A', 'NSE:B']);
    expect(card.overlap).toBe(1);
    expect(card.overlapByChance).toBeCloseTo(0.8, 9);
    expect(card.picksWithIndexPct).toBe(100);
    // Factors are judged on eligible stocks only (E is excluded).
    const relVolume = card.factors.find((x) => x.factor === 'relVolume');
    expect(relVolume).toMatchObject({ correlation: 1, stocks: 4 });

    const text = formatScorecard(card);
    expect(text).toContain("Picks among the day's top 2 movers: 1");
    expect(text).toContain('sector X already has 3');
    expect(formatSummary([card, card])).toContain(
      'Picks among top movers: 2 of 4',
    );
  });

  it('refuses a day whose index candle is not stored yet', () => {
    expect(() =>
      buildScorecard({
        date: '2026-12-23',
        candidates: [],
        daily: new Map(),
        indexDaily: history('NSE:NIFTY 50', { open: 1, close: 1 }),
      }),
    ).toThrow(/No index daily candle/);
  });
});
