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

const DAY = 24 * 60 * 60_000;

describe('DayRoller', () => {
  it('starts once per day however often the feed reconnects', async () => {
    const clock = new SimClock(istTime('09:00:00'));
    const system = fakeSystem();
    const roller = new DayRoller({ clock, system });

    await roller.onConnected();
    clock.advanceBy(60 * 60_000);
    await roller.onConnected();
    await roller.onConnected();

    expect(system.starts).toBe(1);
  });

  it('starts the next day in the same process after the previous day ended', async () => {
    const clock = new SimClock(istTime('09:00:00'));
    const system = fakeSystem();
    const roller = new DayRoller({ clock, system });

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
});
