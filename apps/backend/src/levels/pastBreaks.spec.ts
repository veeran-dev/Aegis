import { pastBreaksOf, type DailyBar } from './pastBreaks';

/** Usual daily move 4%: stop 1%, target 2%. */
const today = { pdc: 100, atrDaily: 4, tradeDate: '2026-12-17' };
const bar = (
  open: number,
  high: number,
  low: number,
  close: number,
): DailyBar => ({ open, high, low, close });
const first = bar(100, 101, 99, 100);
const one = (day: DailyBar) => pastBreaksOf([first, day], today);

describe('pastBreaksOf', () => {
  it('counts target, stop and close results of a buy', () => {
    const target = one(bar(100.5, 103.1, 100.4, 103));
    expect(target).toMatchObject({ breaks: 1, targets: 1 });
    expect(target?.meanPct).toBeCloseTo(2);
    expect(one(bar(100.5, 101.5, 99.5, 100.2))?.meanPct).toBeCloseTo(-1);
    expect(one(bar(100.5, 102, 100.4, 101.505))?.meanPct).toBeCloseTo(0.5);
  });

  it('counts a day that touched both as stopped', () => {
    expect(one(bar(100.5, 104, 99.5, 103))).toMatchObject({
      breaks: 1,
      targets: 0,
      meanPct: -1,
    });
  });

  it('mirrors for a short, and enters from the open after a gap', () => {
    const short = one(bar(99.5, 99.6, 96.9, 97));
    expect(short).toMatchObject({ breaks: 1, targets: 1 });
    // Opened at 103, past the level of 101: measured from 103.
    expect(one(bar(103, 104, 102.5, 104))?.meanPct).toBeCloseTo(100 / 103);
  });

  it('adds up both sides over the days', () => {
    const both = pastBreaksOf(
      [first, bar(100, 101.5, 98.5, 100), bar(100, 101.5, 98.5, 100)],
      today,
    );
    // Day 2 broke both sides; day 3 only equals day 2, which is no break.
    expect(both?.breaks).toBe(2);
  });

  it('is undefined without a break, history or plan', () => {
    expect(one(bar(100, 101, 99, 100))).toBeUndefined();
    expect(pastBreaksOf([first], today)).toBeUndefined();
    expect(
      pastBreaksOf([first, bar(100, 105, 99.5, 104)], {
        ...today,
        atrDaily: 1,
      }),
    ).toBeUndefined();
  });
});
