import { SimClock } from './simClock';
import { formatIst, istDate } from './ist';

const START = new Date('2026-12-17T03:45:00.000Z'); // 09:15 IST

describe('SimClock', () => {
  it('fires one-shot timers in due order, then insertion order for ties', () => {
    const clock = new SimClock(START);
    const fired: string[] = [];
    clock.after(2000, () => fired.push('late'));
    clock.after(1000, () => fired.push('first'));
    clock.after(1000, () => fired.push('second'));

    clock.advanceBy(2000);

    expect(fired).toEqual(['first', 'second', 'late']);
  });

  it('exposes the timer due time as now() while a callback runs', () => {
    const clock = new SimClock(START);
    const seen: number[] = [];
    clock.after(1500, () => seen.push(clock.now().getTime()));

    clock.advanceBy(5000);

    expect(seen).toEqual([START.getTime() + 1500]);
    expect(clock.now().getTime()).toBe(START.getTime() + 5000);
  });

  it('repeats interval timers until cancelled', () => {
    const clock = new SimClock(START);
    let count = 0;
    const cancel = clock.every(5000, () => {
      count += 1;
    });

    clock.advanceBy(15_000);
    cancel();
    clock.advanceBy(15_000);

    expect(count).toBe(3);
  });

  it('runs timers scheduled by a callback if they fall inside the window', () => {
    const clock = new SimClock(START);
    const fired: string[] = [];
    clock.after(1000, () => {
      fired.push('outer');
      clock.after(1000, () => fired.push('inner'));
    });

    clock.advanceBy(2000);

    expect(fired).toEqual(['outer', 'inner']);
  });

  it('does not fire a cancelled timer', () => {
    const clock = new SimClock(START);
    const fn = jest.fn();
    clock.after(1000, fn)();

    clock.advanceBy(2000);

    expect(fn).not.toHaveBeenCalled();
  });

  it('rejects moving backwards and non-positive intervals', () => {
    const clock = new SimClock(START);

    expect(() => clock.advanceTo(new Date(START.getTime() - 1))).toThrow(
      RangeError,
    );
    expect(() => clock.every(0, () => undefined)).toThrow(RangeError);
  });
});

describe('IST helpers', () => {
  it('formats with the +05:30 offset', () => {
    expect(formatIst(START)).toBe('2026-12-17T09:15:00.000+05:30');
  });

  it('returns the IST calendar date across the UTC day boundary', () => {
    expect(istDate(new Date('2026-12-16T19:00:00.000Z'))).toBe('2026-12-17');
  });
});
