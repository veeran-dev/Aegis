import type { MinuteBar } from '../market-data/backfill';
import { SimClock } from '../clock/simClock';
import { istTime } from '../../test/factories/risk';
import { kiteTickEvent } from '../../test/factories/tick';
import { MemoryDailyStateStore } from '../../test/mocks/memoryDailyStateStore';
import { RecordingLogger } from '../../test/mocks/memoryEventStore';
import { MemoryLevelsStore } from '../../test/mocks/memoryLevelsStore';
import { MemorySnapshotStore } from '../../test/mocks/memorySnapshotStore';
import { MemoryCandleRepository } from '../market-data/candleRepository';
import { loadCircuits, type CircuitSource } from './circuits';
import { scheduleDay } from './daySchedule';
import { createTradingSystem } from './tradingSystem';
import type { ReferenceData } from '../config/referenceData';

const circuits: CircuitSource = {
  circuitLimits: async () => ({
    'NSE:TCS': { upper: 110, lower: 90 },
    'NSE:BAD': { upper: 90, lower: 110 },
  }),
};

function setup(
  at = '08:50:00',
  instruments?: Parameters<typeof createTradingSystem>[0]['instruments'],
  referenceData?: ReferenceData,
) {
  const clock = new SimClock(istTime(at));
  const logger = new RecordingLogger();
  const candles = new MemoryCandleRepository();
  let id = 0;
  const system = createTradingSystem({
    clock,
    logger,
    mode: 'paper',
    watchlist: ['NSE:TCS'],
    referenceData,
    candles,
    history: { bars: async () => [], minuteBars: async () => [] },
    instruments,
    snapshotStore: new MemorySnapshotStore(),
    levelsStore: new MemoryLevelsStore(),
    dailyStateStore: new MemoryDailyStateStore(),
    circuits,
    sleep: async () => undefined,
    newId: () => `id-${(id += 1)}`,
  });
  return { clock, logger, system, candles };
}

/** Advances from 09:00 to 15:31, past the close. */
function clock15m(clock: SimClock): void {
  clock.advanceBy((15 * 60 + 31) * 60_000 - 9 * 60 * 60_000);
}

describe('createTradingSystem', () => {
  it('emits reference warnings when the day starts', async () => {
    const { system, logger } = setup('08:50:00', undefined, {
      sectors: {},
      events: [],
      asmGsm: { asOf: '1970-01-01', symbols: [] },
    });
    const alerts: string[] = [];
    system.hub.forModule('orchestrator').on('system.alert', (event) => {
      if (event.payload.level === 'warn') alerts.push(event.payload.message);
    });
    await system.startDay();
    expect(alerts).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Missing sector'),
        expect.stringContaining('ASM/GSM reference data'),
        expect.stringContaining('No ALL-scope'),
      ]),
    );
    for (const message of alerts) {
      expect(logger.lines).toContainEqual(
        expect.objectContaining({ level: 'warn', message }),
      );
    }
  });

  it('loads the instrument master before starting and does not reload during the day', async () => {
    const listInstruments = jest.fn().mockResolvedValue([
      {
        symbol: 'NSE:TCS',
        instrumentToken: 1,
        tickSize: 0.1,
        lotSize: 1,
      },
    ]);
    const { system } = setup('08:50:00', { listInstruments });
    await system.startDay();
    await system.startDay();
    expect(listInstruments).toHaveBeenCalledTimes(1);
    expect(listInstruments).toHaveBeenCalledWith('NSE');
  });

  it('uses the stored previous close when the instrument source fails', async () => {
    const { system, candles, logger } = setup('08:50:00', {
      listInstruments: async () => {
        throw new Error('offline');
      },
    });
    await candles.upsertDaily([
      {
        symbol: 'NSE:TCS',
        tradeDate: '2026-12-16',
        open: 3400,
        high: 3420,
        low: 3390,
        close: 3412.65,
        volume: 1000,
      },
    ]);

    await system.startDay();

    expect(logger.lines).toContainEqual(
      expect.objectContaining({
        message: 'Using indicative previous-close tick size',
        fields: expect.objectContaining({ symbol: 'NSE:TCS', tickSize: 0.1 }),
      }),
    );
    expect(
      logger.lines.some(
        (line) => line.message === 'Symbol excluded: tick size unavailable',
      ),
    ).toBe(false);
  });

  it('alerts and excludes a symbol when no tick size can be resolved', async () => {
    const { system, logger } = setup();
    const alerts: string[] = [];
    system.hub.forModule('orchestrator').on('system.alert', (event) => {
      alerts.push(event.payload.message);
    });

    await system.startDay();

    expect(
      logger.lines.some(
        (line) => line.message === 'Symbol excluded: tick size unavailable',
      ),
    ).toBe(true);
    expect(alerts).toContain(
      'Tick size unavailable for NSE:TCS; excluded today',
    );
  });

  it('starts the day, feeds ticks to the risk quotes, and loads circuit limits', async () => {
    const { clock, system } = setup();

    await system.startDay();
    clock.advanceBy(26 * 60_000);
    system.ingest(kiteTickEvent('09:16:00', { lastPrice: 100.5 }));
    await system.settle();

    expect(system.running).toBe(true);
    expect(system.quotes.quote('NSE:TCS')).toMatchObject({
      ltp: 100.5,
      upperCircuit: 110,
      lowerCircuit: 90,
    });
    expect(system.symbols).toEqual(['NSE:TCS', 'NSE:NIFTY 50']);
  });

  it('ignores feed events before the day has started', () => {
    const { system } = setup();

    system.ingest(kiteTickEvent('09:16:00'));

    expect(system.quotes.quote('NSE:TCS')).toBeUndefined();
  });

  it('squares off at 15:15 and winds down at the close', async () => {
    const { clock, system } = setup('09:00:00');
    const squareOff = jest.spyOn(system.executor, 'squareOffAll');
    await system.startDay();

    clock.advanceBy((15 * 60 + 14) * 60_000 - 9 * 60 * 60_000);
    expect(squareOff).not.toHaveBeenCalled();
    clock.advanceBy(60_000);
    expect(squareOff).toHaveBeenCalledTimes(1);

    clock.advanceBy(15 * 60_000);
    await system.settle();
    expect(system.running).toBe(false);
  });

  it('sweeps the finished session for missing candles at the close, but not on a mid-session stop', async () => {
    const closing = setup('09:00:00');
    const sweep = jest.spyOn(closing.system, 'repairDay');
    await closing.system.startDay();
    clock15m(closing.clock);
    await closing.system.settle();
    await new Promise((resolve) => setImmediate(resolve));
    expect(sweep).toHaveBeenCalledTimes(1);

    const stopping = setup('09:00:00');
    const midSweep = jest.spyOn(stopping.system, 'repairDay');
    await stopping.system.startDay();
    stopping.clock.advanceBy(2 * 60 * 60_000); // 11:00, e.g. Ctrl+C for a fix
    await stopping.system.endDay();
    expect(midSweep).not.toHaveBeenCalled();
  });

  it('refuses live mode without an explicit broker', () => {
    expect(() =>
      createTradingSystem({
        ...({} as Parameters<typeof createTradingSystem>[0]),
        mode: 'live',
        watchlist: [],
      }),
    ).toThrow('Live mode needs an explicit broker');
  });
});

describe('loadCircuits', () => {
  it('skips symbols with missing or inverted limits and survives a failing source', async () => {
    const logger = new RecordingLogger();
    const set: string[] = [];
    const sink = { setCircuits: (symbol: string) => set.push(symbol) };

    const loaded = await loadCircuits(
      circuits,
      sink,
      ['NSE:TCS', 'NSE:BAD', 'NSE:NONE'],
      logger,
    );
    const failed = await loadCircuits(
      {
        circuitLimits: async () => {
          throw new Error('quote API down');
        },
      },
      sink,
      ['NSE:TCS'],
      logger,
    );

    expect(loaded).toEqual(['NSE:TCS']);
    expect(set).toEqual(['NSE:TCS']);
    expect(failed).toEqual([]);
  });
});

describe('scheduleDay', () => {
  it('does not fire a time that has already passed when the day starts late', () => {
    const clock = new SimClock(istTime('15:20:00'));
    const fired: string[] = [];

    scheduleDay(
      clock,
      { squareOff: '15:15', close: '15:30' },
      {
        onSquareOff: () => fired.push('squareOff'),
        onClose: () => fired.push('close'),
      },
    );
    clock.advanceBy(11 * 60_000);

    expect(fired).toEqual(['close']);
  });

  it('can be cancelled', () => {
    const clock = new SimClock(istTime('09:00:00'));
    const fired: string[] = [];
    const cancel = scheduleDay(
      clock,
      { squareOff: '15:15', close: '15:30' },
      { onSquareOff: () => fired.push('a'), onClose: () => fired.push('b') },
    );

    cancel();
    clock.advanceBy(7 * 60 * 60_000);

    expect(fired).toEqual([]);
  });
});

describe('startDay wiring (regression: stocks stuck DISABLED)', () => {
  it('enables a stock whose levels were computed during startDay', async () => {
    const clock = new SimClock(istTime('08:50:00'));
    const day = 24 * 60 * 60_000;
    const bars = async (
      _symbol: string,
      interval: string,
      from: Date,
      to: Date,
    ) => {
      const out: MinuteBar[] = [];
      if (interval !== 'day') {
        const step =
          (interval === '15minute' ? 15 : interval === '5minute' ? 5 : 1) *
          60_000;
        const firstDay = Math.floor(from.getTime() / day) * day;
        for (let d = firstDay; d < to.getTime(); d += day) {
          const open = d + (3 * 60 + 45) * 60_000; // 09:15 IST
          const close = d + 10 * 60 * 60_000; // 15:30 IST
          for (let t = open; t < close; t += step) {
            if (t < from.getTime() || t >= to.getTime()) continue;
            const i = out.length;
            out.push({
              start: new Date(t),
              open: 100 + (i % 7) * 0.1,
              high: 101 + (i % 7) * 0.1,
              low: 99 + (i % 7) * 0.1,
              close: 100.5 + (i % 7) * 0.1,
              volume: 10_000,
            });
          }
        }
        return out;
      }
      for (let t = from.getTime(); t < to.getTime(); t += day) {
        const i = out.length;
        out.push({
          start: new Date(t),
          open: 100 + i * 0.1,
          high: 102 + i * 0.1,
          low: 98 + i * 0.1,
          close: 101 + i * 0.1,
          volume: 1_000_000,
        });
      }
      return out;
    };
    const system = createTradingSystem({
      clock,
      logger: new RecordingLogger(),
      mode: 'paper',
      watchlist: ['NSE:TCS'],
      candles: new MemoryCandleRepository(),
      history: { bars, minuteBars: async () => [] },
      instruments: {
        listInstruments: async () => [
          { symbol: 'NSE:TCS', instrumentToken: 1, tickSize: 0.1, lotSize: 1 },
          {
            symbol: 'NSE:NIFTY 50',
            instrumentToken: 2,
            tickSize: 0.05,
            lotSize: 1,
          },
        ],
      },
      snapshotStore: new MemorySnapshotStore(),
      levelsStore: new MemoryLevelsStore(),
      dailyStateStore: new MemoryDailyStateStore(),
      circuits,
      sleep: async () => undefined,
      newId: () => 'id',
    });
    const levelsReady: string[][] = [];
    system.hub.forModule('orchestrator').on('levels.ready', (e) => {
      levelsReady.push(e.payload.map((l) => l.symbol));
    });

    await system.startDay();

    expect(levelsReady.at(-1)).toContain('NSE:TCS');
    expect(system.signals.stateOf('NSE:TCS')?.state).toBe('IDLE');
  });
});
