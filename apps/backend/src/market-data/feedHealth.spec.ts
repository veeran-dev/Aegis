import type { FeedHealthEvent } from '../bus/events';
import { SimClock } from '../clock/simClock';
import { FeedHealthMonitor } from './feedHealth';

const START = new Date('2026-12-17T03:45:00.000Z');

function setup(symbols = ['NSE:TCS', 'NSE:INFY']) {
  const clock = new SimClock(START);
  const events: FeedHealthEvent[] = [];
  const monitor = new FeedHealthMonitor(clock, (e) => events.push(e));
  monitor.start(symbols);
  return { clock, monitor, events };
}

describe('FeedHealthMonitor', () => {
  it('publishes DOWN with every symbol untrusted until the socket connects', () => {
    const { events } = setup();

    expect(events).toEqual([
      { state: 'DOWN', staleSymbols: ['NSE:TCS', 'NSE:INFY'] },
    ]);
  });

  it('is HEALTHY once connected and publishes the change immediately', () => {
    const { monitor, events } = setup();

    monitor.onSocketState(true);

    expect(events[events.length - 1]).toEqual({
      state: 'HEALTHY',
      staleSymbols: [],
    });
  });

  it('becomes DEGRADED when a symbol has no tick for 60 s, and recovers on its next tick', () => {
    const { clock, monitor, events } = setup();
    monitor.onSocketState(true);

    clock.advanceBy(30_000);
    monitor.onTick('NSE:TCS');
    monitor.onTick('NSE:INFY');
    clock.advanceBy(59_000);
    monitor.onTick('NSE:TCS');
    clock.advanceBy(1_000); // INFY silent for 60 s, TCS for 1 s

    expect(events[events.length - 1]).toEqual({
      state: 'DEGRADED',
      staleSymbols: ['NSE:INFY'],
    });

    monitor.onTick('NSE:INFY');
    clock.advanceBy(5_000);
    expect(events[events.length - 1].state).toBe('HEALTHY');
  });

  it('goes DOWN on disconnect and restarts staleness from the reconnect time', () => {
    const { clock, monitor, events } = setup();
    monitor.onSocketState(true);
    monitor.onTick('NSE:TCS');
    monitor.onTick('NSE:INFY');
    clock.advanceBy(120_000);

    monitor.onSocketState(false);
    expect(events[events.length - 1].state).toBe('DOWN');

    monitor.onSocketState(true);
    expect(events[events.length - 1].state).toBe('HEALTHY');
    clock.advanceBy(61_000);
    expect(events[events.length - 1].state).toBe('DEGRADED');
  });

  it('re-publishes every 5 seconds even without a change', () => {
    const { clock, events } = setup();
    const initial = events.length;

    clock.advanceBy(15_000);

    expect(events.length).toBe(initial + 3);
  });

  it('does not publish a duplicate for a repeated socket state', () => {
    const { monitor, events } = setup();
    monitor.onSocketState(true);
    const count = events.length;

    monitor.onSocketState(true);

    expect(events).toHaveLength(count);
  });
});
