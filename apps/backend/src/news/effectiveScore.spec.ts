import { newsScore } from '../../test/factories/news';
import { effectiveNewsScore, NewsBook } from './effectiveScore';
import { isRoutine } from './routineFilter';
import { SymbolMapper } from './symbolMapper';

const at = (minutesAfter: number) =>
  new Date(
    new Date('2026-12-17T04:45:00.000Z').getTime() + minutesAfter * 60_000,
  );

describe('effectiveNewsScore', () => {
  it('is sentiment x impact weight x confidence at publication', () => {
    expect(effectiveNewsScore([newsScore()], at(0))).toBeCloseTo(0.72, 8);
  });

  it('halves every 90 minutes', () => {
    expect(effectiveNewsScore([newsScore()], at(90))).toBeCloseTo(0.36, 8);
    expect(effectiveNewsScore([newsScore()], at(180))).toBeCloseTo(0.18, 8);
  });

  it('weights impact, sums scores and clamps to [-1, 1]', () => {
    const medium = newsScore({ impact: 'MEDIUM', sentiment: 1, confidence: 1 });
    expect(effectiveNewsScore([medium], at(0))).toBeCloseTo(0.6, 8);
    const many = Array.from({ length: 5 }, () => newsScore());
    expect(effectiveNewsScore(many, at(0))).toBe(1);
    const negative = Array.from({ length: 5 }, () =>
      newsScore({ sentiment: -1 }),
    );
    expect(effectiveNewsScore(negative, at(0))).toBe(-1);
  });

  it('is neutral with no scores or zero confidence', () => {
    expect(effectiveNewsScore([], at(0))).toBe(0);
    expect(effectiveNewsScore([newsScore({ confidence: 0 })], at(0))).toBe(0);
  });
});

describe('NewsBook', () => {
  it('answers per symbol', () => {
    const book = new NewsBook();
    book.add(newsScore());

    expect(book.effectiveScore('NSE:TCS', at(0))).toBeGreaterThan(0);
    expect(book.effectiveScore('NSE:INFY', at(0))).toBe(0);
  });
});

describe('isRoutine / SymbolMapper', () => {
  it('skips routine filings by keyword, case-insensitively', () => {
    expect(isRoutine({ subject: 'Closure of TRADING WINDOW' })).toBe(true);
    expect(isRoutine({ subject: 'Award of order' })).toBe(false);
  });

  it('maps only watched stocks', () => {
    const mapper = new SymbolMapper(['NSE:TCS', 'NSE:M&M']);

    expect(mapper.map('tcs')).toBe('NSE:TCS');
    expect(mapper.map('M&M')).toBe('NSE:M&M');
    expect(mapper.map('WIPRO')).toBeUndefined();
  });
});
