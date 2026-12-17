import { Writable } from 'node:stream';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InProcessBus } from '../bus/inProcessBus';
import { SimClock } from '../clock/simClock';
import { alertEnvelope } from '../../test/factories/envelope';
import {
  MemoryEventSink,
  MemorySpillStore,
  RecordingLogger,
} from '../../test/mocks/memoryEventStore';
import { createAppLogger } from './appLogger';
import { EventLogger, type EventLoggerOptions } from './eventLogger';
import { NdjsonSpillStore } from './ndjsonSpillStore';

const START = new Date('2026-12-17T03:45:00.000Z');
const OPTIONS: EventLoggerOptions = {
  flushIntervalMs: 500,
  flushBatchSize: 3,
  maxQueuedEvents: 5,
  sampleEvery: {},
};

function setup(options: EventLoggerOptions = OPTIONS) {
  const clock = new SimClock(START);
  const sink = new MemoryEventSink();
  const spill = new MemorySpillStore();
  const logger = new RecordingLogger();
  const eventLogger = new EventLogger(clock, sink, spill, logger, options);
  return { clock, sink, spill, logger, eventLogger };
}

describe('EventLogger', () => {
  it('records events published on the bus (publisher -> bus -> logger -> sink)', async () => {
    const { clock, sink, logger, eventLogger } = setup();
    const bus = new InProcessBus(clock, 'paper', logger);
    eventLogger.attach(bus);

    bus.forModule('market-data').emit('feed.health', {
      state: 'HEALTHY',
      staleSymbols: [],
    });
    await eventLogger.settle();

    const [stored] = [...sink.stored.values()];
    expect(stored).toMatchObject({ type: 'feed.health', mode: 'paper' });
  });

  it('flushes when the batch size is reached', async () => {
    const { sink, eventLogger } = setup();
    const record = eventLogger.record.bind(eventLogger);

    record(alertEnvelope());
    record(alertEnvelope());
    await Promise.resolve();
    expect(sink.stored.size).toBe(0);

    record(alertEnvelope());
    await eventLogger.settle();

    expect(sink.stored.size).toBe(3);
  });

  it('keeps only every Nth event of a sampled type and all other types', async () => {
    const { clock, sink, eventLogger } = setup({
      ...OPTIONS,
      flushBatchSize: 100,
      maxQueuedEvents: 100,
      sampleEvery: { 'system.alert': 3 },
    });
    const bus = new InProcessBus(clock, 'paper', new RecordingLogger());
    eventLogger.attach(bus);
    const module = bus.forModule('logger');

    for (let i = 0; i < 7; i += 1) {
      module.emit('system.alert', { level: 'info', message: `a${i}` });
    }
    module.emit('feed.health', { state: 'HEALTHY', staleSymbols: [] });
    await eventLogger.settle();

    const alerts = [...sink.stored.values()]
      .filter((e) => e.type === 'system.alert')
      .map((e) => (e.type === 'system.alert' ? e.payload.message : ''));
    expect(alerts).toEqual(['a0', 'a3', 'a6']);
    expect(sink.stored.size).toBe(4);
    expect(eventLogger.stats().sampledOut).toBe(4);
  });

  it('flushes a partial batch after the flush interval', async () => {
    const { clock, sink, eventLogger } = setup();
    const bus = new InProcessBus(clock, 'paper', new RecordingLogger());
    eventLogger.attach(bus);

    bus
      .forModule('logger')
      .emit('system.alert', { level: 'info', message: 'a' });
    clock.advanceBy(499);
    await eventLogger.settle();
    expect(sink.stored.size).toBe(1); // settle() forces the flush

    bus
      .forModule('logger')
      .emit('system.alert', { level: 'info', message: 'b' });
    clock.advanceBy(500);
    await eventLogger.settle();
    expect(sink.stored.size).toBe(2);
  });

  it('spills to the local store while the sink is down and replays on recovery', async () => {
    const { clock, sink, spill, eventLogger } = setup();
    const bus = new InProcessBus(clock, 'paper', new RecordingLogger());
    eventLogger.attach(bus);
    const module = bus.forModule('logger');

    sink.available = false;
    module.emit('system.alert', { level: 'info', message: 'during outage' });
    await eventLogger.settle();
    expect(spill.items).toHaveLength(1);
    expect(sink.stored.size).toBe(0);

    sink.available = true;
    module.emit('system.alert', { level: 'info', message: 'after recovery' });
    await eventLogger.settle();

    expect(sink.stored.size).toBe(2);
    expect(spill.items).toHaveLength(0);
    expect(eventLogger.stats()).toMatchObject({
      written: 1,
      spilled: 1,
      replayed: 1,
      dropped: 0,
    });
  });

  it('replays a spill file left by a previous run on start()', async () => {
    const { sink, spill, eventLogger } = setup();
    spill.items = [alertEnvelope(), alertEnvelope()];

    await eventLogger.start();
    await eventLogger.settle();

    expect(sink.stored.size).toBe(2);
    expect(spill.items).toHaveLength(0);
  });

  it('keeps order and loses nothing when the sink fails during replay', async () => {
    const { sink, spill, eventLogger } = setup();
    const old = alertEnvelope();
    spill.items = [old];
    await eventLogger.start();
    sink.available = false;
    const record = eventLogger.record.bind(eventLogger);
    const fresh = alertEnvelope();

    record(fresh);
    await eventLogger.settle();

    expect(spill.items.map((e) => e.id)).toEqual([old.id, fresh.id]);
  });

  it('drops events beyond the memory bound and counts them, without throwing', async () => {
    const { sink, eventLogger, logger } = setup();
    sink.available = true;
    const record = eventLogger.record.bind(eventLogger);

    for (let i = 0; i < 8; i += 1) record(alertEnvelope());
    await eventLogger.settle();

    expect(eventLogger.stats().dropped).toBe(3);
    expect(sink.stored.size).toBe(5);
    expect(
      logger.lines.filter((l) => l.message.includes('queue is full')),
    ).toHaveLength(1);
  });

  it('counts events as lost (and keeps running) when both sink and spill fail', async () => {
    const { sink, spill, eventLogger } = setup();
    sink.available = false;
    spill.failing = true;
    const record = eventLogger.record.bind(eventLogger);

    record(alertEnvelope());
    await expect(eventLogger.settle()).resolves.toBeUndefined();

    expect(eventLogger.stats()).toMatchObject({ dropped: 1, queued: 0 });
  });

  it('flushes buffered events on stop() and ignores later events', async () => {
    const { sink, eventLogger } = setup();
    const record = eventLogger.record.bind(eventLogger);

    record(alertEnvelope());
    await eventLogger.stop();
    record(alertEnvelope());
    await eventLogger.settle();

    expect(sink.stored.size).toBe(1);
  });
});

describe('NdjsonSpillStore', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'spill-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('round-trips envelopes in order and clears', async () => {
    const store = new NdjsonSpillStore(join(dir, 'nested'));
    const a = alertEnvelope();
    const b = alertEnvelope();

    await store.append([a]);
    await store.append([b]);

    expect((await store.readAll()).map((e) => e.id)).toEqual([a.id, b.id]);
    await store.clear();
    expect(await store.readAll()).toEqual([]);
  });

  it('returns an empty list when nothing was ever spilled', async () => {
    expect(await new NdjsonSpillStore(dir).readAll()).toEqual([]);
  });
});

describe('createAppLogger', () => {
  function capture() {
    const lines: Record<string, unknown>[] = [];
    const destination = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        lines.push(JSON.parse(chunk.toString()) as Record<string, unknown>);
        callback();
      },
    });
    return { lines, destination };
  }

  it('adds mode and child bindings (e.g. correlationId) to every line', () => {
    const { lines, destination } = capture();
    const logger = createAppLogger({
      level: 'info',
      mode: 'paper',
      destination,
    });

    logger.child({ correlationId: 'sig-7' }).info('order placed', { qty: 10 });

    expect(lines[0]).toMatchObject({
      msg: 'order placed',
      mode: 'paper',
      correlationId: 'sig-7',
      qty: 10,
    });
  });

  it('redacts credentials', () => {
    const { lines, destination } = capture();
    const logger = createAppLogger({
      level: 'info',
      mode: 'paper',
      destination,
    });

    logger.info('login', { accessToken: 'abc', nested: { apiKey: 'k' } });

    expect(lines[0].accessToken).toBe('[redacted]');
    expect(lines[0].nested).toEqual({ apiKey: '[redacted]' });
  });
});
