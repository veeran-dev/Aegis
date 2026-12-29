import { istTime } from '../../test/factories/risk';
import { SimClock } from '../clock/simClock';
import { exitAfterClose, type ExitReason } from './afterCloseExit';

function setup(start = '09:00:00') {
  const clock = new SimClock(istTime(start));
  const state = { busy: false };
  const exits: ExitReason[] = [];
  exitAfterClose({
    clock,
    close: '15:30',
    exitLatest: '17:30',
    checkEveryMs: 15_000,
    isBusy: () => state.busy,
    exit: (reason) => exits.push(reason),
  });
  return { clock, state, exits };
}

describe('exitAfterClose', () => {
  it('stays open until the close, also when no trading day ever started', () => {
    const h = setup();
    h.clock.advanceTo(istTime('15:29:59'));
    expect(h.exits).toEqual([]);
    h.clock.advanceTo(istTime('15:30:15'));
    expect(h.exits).toEqual(['DAY_SAVED']);
  });

  it('waits while the day is being saved, then exits once', () => {
    const h = setup();
    h.state.busy = true;
    h.clock.advanceTo(istTime('15:50:00'));
    expect(h.exits).toEqual([]);
    h.state.busy = false;
    h.clock.advanceTo(istTime('18:00:00'));
    expect(h.exits).toEqual(['DAY_SAVED']);
  });

  it('does not wait past the latest time', () => {
    const h = setup();
    h.state.busy = true;
    h.clock.advanceTo(istTime('17:29:59'));
    expect(h.exits).toEqual([]);
    h.clock.advanceTo(istTime('17:30:15'));
    expect(h.exits).toEqual(['TIME_LIMIT']);
  });

  it('exits after sleeping into the next morning', () => {
    const clock = new SimClock(istTime('15:00:00'));
    const exits: ExitReason[] = [];
    exitAfterClose({
      clock,
      close: '15:30',
      exitLatest: '17:30',
      // No check happens while the Mac sleeps.
      checkEveryMs: 17 * 3_600_000,
      isBusy: () => true,
      exit: (reason) => exits.push(reason),
    });
    clock.advanceBy(17 * 3_600_000); // 08:00
    expect(exits).toEqual(['NEW_DATE']);
  });
});
