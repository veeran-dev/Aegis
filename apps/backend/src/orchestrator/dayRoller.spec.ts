import { SimClock } from '../clock/simClock';
import { istTime } from '../../test/factories/risk';
import { DayRoller, type DaySystem } from './dayRoller';

function fakeSystem(): DaySystem & {
  starts: number;
  ends: number;
  fail?: boolean;
} {
  const system = {
    running: false,
    starts: 0,
    ends: 0,
    fail: undefined as boolean | undefined,
    async startDay() {
      if (system.fail) throw new Error('boom');
      system.starts += 1;
      system.running = true;
    },
    async endDay() {
      system.ends += 1;
      system.running = false;
    },
  };
  return system;
}

const WINDOW = {
  startFrom: '07:00',
  close: '15:30',
  isConnected: () => true,
};
const DAY = 24 * 60 * 60_000;

describe('DayRoller', () => {
  it('starts once per day however often the feed reconnects', async () => {
    const clock = new SimClock(istTime('09:00:00'));
    const system = fakeSystem();
    const roller = new DayRoller({ ...WINDOW, clock, system });

    await roller.onConnected();
    clock.advanceBy(60 * 60_000);
    await roller.onConnected();
    await roller.onConnected();

    expect(system.starts).toBe(1);
  });

  it('starts the next day in the same process after the previous day ended', async () => {
    const clock = new SimClock(istTime('09:00:00'));
    const system = fakeSystem();
    const roller = new DayRoller({ ...WINDOW, clock, system });

    await roller.onConnected();
    await system.endDay(); // 15:30 close
    clock.advanceBy(DAY);
    await roller.onConnected();

    expect(system.starts).toBe(2);
  });

  it('ends a day that never wound down before starting the new one', async () => {
    const clock = new SimClock(istTime('09:00:00'));
    const system = fakeSystem();
    const started: string[] = [];
    const roller = new DayRoller({
      ...WINDOW,
      clock,
      system,
      onStarted: (d) => started.push(d),
    });

    await roller.onConnected();
    clock.advanceBy(DAY); // still running from yesterday
    await roller.onConnected();

    expect(system.ends).toBe(1);
    expect(system.starts).toBe(2);
    expect(started).toHaveLength(2);
    expect(started[0]).not.toBe(started[1]);
  });

  it('retries on the next connect after a failed start', async () => {
    const clock = new SimClock(istTime('09:00:00'));
    const system = fakeSystem();
    const failures: unknown[] = [];
    const roller = new DayRoller({
      ...WINDOW,
      clock,
      system,
      onFailed: (_d, e) => failures.push(e),
    });

    system.fail = true;
    await roller.onConnected();
    system.fail = false;
    await roller.onConnected();

    expect(failures).toHaveLength(1);
    expect(system.starts).toBe(1);
  });

  it.each([
    ['15:29:59', 1],
    ['15:30:00', 0],
    ['20:00:00', 0],
  ])('login at %s starts %i trading days', async (time, starts) => {
    const clock = new SimClock(istTime(time));
    const system = fakeSystem();
    const skipped: string[] = [];
    const roller = new DayRoller({
      ...WINDOW,
      clock,
      system,
      onSkipped: (r) => skipped.push(r),
    });
    await roller.onConnected();
    await roller.onConnected();
    expect(system.starts).toBe(starts);
    expect(skipped).toHaveLength(starts ? 0 : 1);
  });

  it.each([true, false])(
    'a reconnect at night waits for 07:00 (still connected then: %s)',
    async (connected) => {
      const clock = new SimClock(istTime('00:10:00'));
      const system = fakeSystem();
      const roller = new DayRoller({
        ...WINDOW,
        isConnected: () => connected,
        clock,
        system,
      });
      await roller.onConnected();
      await roller.onConnected();
      clock.advanceTo(istTime('06:59:59'));
      expect(system.starts).toBe(0);
      clock.advanceTo(istTime('07:00:00'));
      await new Promise(setImmediate);
      expect(system.starts).toBe(connected ? 1 : 0);
      clock.advanceTo(istTime('08:45:00'));
      await roller.onConnected(); // the morning login
      expect(system.starts).toBe(1);
    },
  );
});
