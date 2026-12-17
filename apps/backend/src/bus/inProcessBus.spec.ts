import { SimClock } from '../clock/simClock';
import { RecordingLogger } from '../../test/mocks/memoryEventStore';
import { InProcessBus } from './inProcessBus';
import type { AnyEnvelope } from './envelope';

const START = new Date('2026-12-17T03:45:00.000Z'); // 09:15 IST

function setup() {
  const logger = new RecordingLogger();
  const bus = new InProcessBus(new SimClock(START), 'paper', logger);
  return { bus, logger };
}

describe('InProcessBus', () => {
  it('delivers a complete envelope stamped by the clock, mode and source', () => {
    const { bus } = setup();
    const received: AnyEnvelope[] = [];
    bus.onAny((envelope) => {
      received.push(envelope);
    });

    bus.forModule('market-data').emit(
      'feed.health',
      { state: 'HEALTHY', staleSymbols: [] },
      {
        correlationId: 'sig-1',
      },
    );

    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      type: 'feed.health',
      ts: '2026-12-17T09:15:00.000+05:30',
      source: 'market-data',
      mode: 'paper',
      correlationId: 'sig-1',
      payload: { state: 'HEALTHY', staleSymbols: [] },
    });
    expect(received[0].id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('delivers to typed subscribers of that event only, in registration order', () => {
    const { bus } = setup();
    const producer = bus.forModule('market-data');
    const consumer = bus.forModule('indicators');
    const calls: string[] = [];
    consumer.on('feed.health', () => {
      calls.push('first');
    });
    consumer.on('feed.health', () => {
      calls.push('second');
    });
    consumer.on('system.alert', () => {
      calls.push('wrong-event');
    });

    producer.emit('feed.health', { state: 'DOWN', staleSymbols: ['NSE:TCS'] });

    expect(calls).toEqual(['first', 'second']);
  });

  it('queues events emitted from handlers so delivery stays breadth-first', () => {
    const { bus } = setup();
    const module = bus.forModule('signal-engine');
    const order: string[] = [];
    module.on('feed.health', () => {
      order.push('health:a');
      module.emit('system.alert', { level: 'info', message: 'from handler' });
      order.push('health:a-done');
    });
    module.on('feed.health', () => {
      order.push('health:b');
    });
    module.on('system.alert', () => {
      order.push('alert');
    });

    module.emit('feed.health', { state: 'HEALTHY', staleSymbols: [] });

    expect(order).toEqual(['health:a', 'health:a-done', 'health:b', 'alert']);
  });

  it('isolates a throwing handler, logs it and raises a system.alert', () => {
    const { bus, logger } = setup();
    const module = bus.forModule('indicators');
    const alerts: string[] = [];
    const healthy = jest.fn();
    module.on('feed.health', () => {
      throw new Error('boom');
    });
    module.on('feed.health', healthy);
    module.on('system.alert', (e) => {
      alerts.push(e.payload.message);
    });

    module.emit('feed.health', { state: 'HEALTHY', staleSymbols: [] });

    expect(healthy).toHaveBeenCalledTimes(1);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toContain('boom');
    expect(logger.lines.some((l) => l.level === 'error')).toBe(true);
  });

  it('handles rejected async handlers without crashing', async () => {
    const { bus, logger } = setup();
    const module = bus.forModule('indicators');
    module.on('feed.health', async () => {
      throw new Error('async boom');
    });

    module.emit('feed.health', { state: 'HEALTHY', staleSymbols: [] });
    await new Promise((resolve) => setImmediate(resolve));

    expect(logger.lines.map((l) => l.fields?.reason)).toContain('async boom');
  });

  it('tolerates handlers that return a non-promise value', () => {
    const { bus, logger } = setup();
    const module = bus.forModule('indicators');
    const seen: number[] = [];
    // Deliberately violates the handler type to mimic an untyped/JS caller.
    const sloppyHandler = (() => seen.push(1)) as unknown as () => void;
    module.on('feed.health', sloppyHandler);

    module.emit('feed.health', { state: 'HEALTHY', staleSymbols: [] });

    expect(seen).toEqual([1]);
    expect(logger.lines).toHaveLength(0);
  });

  it('does not loop when a system.alert handler itself fails', () => {
    const { bus, logger } = setup();
    const module = bus.forModule('execution');
    let calls = 0;
    module.on('system.alert', () => {
      calls += 1;
      throw new Error('alert handler broke');
    });

    module.emit('system.alert', { level: 'error', message: 'x' });

    expect(calls).toBe(1);
    expect(logger.lines.filter((l) => l.level === 'error')).toHaveLength(1);
  });
});
