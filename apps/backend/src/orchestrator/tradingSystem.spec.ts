import { applyRuleExperiments } from '../simulator/ruleOverrides';
import type { MinuteBar } from '../market-data/backfill';
import { SimClock } from '../clock/simClock';
import { istTime } from '../../test/factories/risk';
import { kiteTickEvent } from '../../test/factories/tick';
import { MemoryDailyStateStore } from '../../test/mocks/memoryDailyStateStore';
import { announcement, llmJson } from '../../test/factories/news';
import { MemoryScoreStore } from '../../test/mocks/memoryScoreStore';
import { RecordingLogger } from '../../test/mocks/memoryEventStore';
import { MemoryLevelsStore } from '../../test/mocks/memoryLevelsStore';
import { MemorySnapshotStore } from '../../test/mocks/memorySnapshotStore';
import { MemoryCandleRepository } from '../market-data/candleRepository';
import { loadCircuits, type CircuitSource } from './circuits';
import { DayRoller } from './dayRoller';
import { scheduleDay } from './daySchedule';
import { createTradingSystem } from './tradingSystem';
import { MemorySelectionStore } from '../scanner/selectionStore';
import { scannerConfig } from '../config/scanner';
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
  extra: Partial<Parameters<typeof createTradingSystem>[0]> = {},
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
    ...extra,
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
      groups: {},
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

  it('streams extra stocks without trading or processing them', async () => {
    const row = (symbol: string, instrumentToken: number) => ({
      symbol,
      instrumentToken,
      tickSize: 0.1,
      lotSize: 1,
    });
    const subscribe = jest.fn().mockResolvedValue(undefined);
    const { system, clock } = setup(
      '08:50:00',
      {
        listInstruments: async () => [row('NSE:TCS', 1), row('NSE:EXTRA', 2)],
      },
      undefined,
      {
        feed: { subscribe },
        alsoStream: async () => [
          { instrument: 'NSE:EXTRA', company: 'Extra Ltd.' },
          { instrument: 'NSE:UNKNOWN', company: 'Unknown Ltd.' },
          { instrument: 'NSE:TCS', company: 'TCS Ltd.' },
        ],
      },
    );
    const seen: string[] = [];
    system.hub.forModule('orchestrator').on('tick', (event) => {
      seen.push(event.payload.symbol);
    });
    await system.startDay();
    expect(subscribe).toHaveBeenCalledWith([...system.symbols, 'NSE:EXTRA']);
    expect(system.symbols).not.toContain('NSE:EXTRA');
    expect(system.picks).toEqual(['NSE:TCS']);
    clock.advanceTo(istTime('09:16:00'));
    system.ingest(kiteTickEvent('09:16:00', { instrument: 'NSE:EXTRA' }));
    system.ingest(kiteTickEvent('09:16:00'));
    expect(seen).toEqual(['NSE:TCS']);
  });

  it('starts the day when the extra stocks cannot be loaded', async () => {
    const subscribe = jest.fn().mockResolvedValue(undefined);
    const { system } = setup('08:50:00', undefined, undefined, {
      feed: { subscribe },
      alsoStream: async () => {
        throw new Error('no table');
      },
    });
    await system.startDay();
    expect(system.running).toBe(true);
    expect(subscribe).toHaveBeenCalledWith([...system.symbols]);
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

  it('starts the next day with clean limits when the process keeps running', async () => {
    const { clock, system } = setup('09:00:00');
    const roller = new DayRoller({
      clock,
      system,
      startFrom: '07:00',
      close: '15:30',
      isConnected: () => true,
    });
    await roller.onConnected();
    system.risk.tripManually('test');
    expect(system.risk.isKillSwitchOn).toBe(true);

    clock.advanceBy(24 * 60 * 60_000);
    await system.settle();
    await roller.onConnected();

    expect(roller.tradeDate).toBe('2026-12-18');
    expect(system.running).toBe(true);
    expect(system.risk.isKillSwitchOn).toBe(false);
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

  it('after the close, tops up history for recently recorded stocks (for replays)', async () => {
    const requested: string[] = [];
    const history = {
      bars: async (symbol: string) => {
        requested.push(symbol);
        return [];
      },
      minuteBars: async () => [],
    };
    const recentlyRecorded = async () => ['NSE:INFY'];
    const closing = setup('09:00:00', undefined, undefined, {
      history,
      recentlyRecorded,
    });
    await closing.system.startDay();
    expect(requested).not.toContain('NSE:INFY');
    clock15m(closing.clock);
    await closing.system.settle();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    expect(requested).toContain('NSE:INFY');
    expect(
      closing.logger.lines.find(
        (l) => l.message === 'History topped up for replays',
      )?.fields,
    ).toMatchObject({ symbols: 1 });

    const stopping = setup('09:00:00', undefined, undefined, {
      history: {
        ...history,
        bars: async (symbol: string) => (requested.push(`mid:${symbol}`), []),
      },
      recentlyRecorded,
    });
    await stopping.system.startDay();
    stopping.clock.advanceBy(2 * 60 * 60_000);
    await stopping.system.endDay();
    expect(requested).not.toContain('mid:NSE:INFY');
  });

  it('runs the after-close task once after a full session, never on a mid-session stop', async () => {
    const ran: string[] = [];
    const afterClose = async (date: string) => {
      ran.push(date);
    };
    const closing = setup('09:00:00', undefined, undefined, { afterClose });
    await closing.system.startDay();
    clock15m(closing.clock);
    await closing.system.settle();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    expect(ran).toEqual(['2026-12-17']);

    const stopping = setup('09:00:00', undefined, undefined, { afterClose });
    await stopping.system.startDay();
    stopping.clock.advanceBy(2 * 60 * 60_000);
    await stopping.system.endDay();
    expect(ran).toEqual(['2026-12-17']);
  });

  it('is busy until the last save of the day is done, also when it fails', async () => {
    for (const fails of [false, true]) {
      let finish: () => void = () => undefined;
      const saving = new Promise<void>((resolve, reject) => {
        finish = () => (fails ? reject(new Error('no database')) : resolve());
      });
      const { clock, system } = setup('09:00:00', undefined, undefined, {
        onDayEnded: () => saving,
      });
      expect(system.busy).toBe(false);
      await system.startDay();
      expect(system.busy).toBe(true);
      clock15m(clock);
      await system.settle();
      await new Promise((resolve) => setImmediate(resolve));
      expect(system.running).toBe(false);
      expect(system.busy).toBe(true);
      finish();
      await new Promise((resolve) => setImmediate(resolve));
      expect(system.busy).toBe(false);
    }
  });

  it('a failing after-close task is logged, not thrown', async () => {
    const closing = setup('09:00:00', undefined, undefined, {
      afterClose: async () => {
        throw new Error('replay broke');
      },
    });
    await closing.system.startDay();
    clock15m(closing.clock);
    await closing.system.settle();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    expect(
      closing.logger.lines.find((l) => l.message === 'After-close task failed')
        ?.fields,
    ).toMatchObject({ reason: 'replay broke' });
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

  it('refuses practice mode in live, however it is switched on', () => {
    const live = {
      ...({} as Parameters<typeof createTradingSystem>[0]),
      mode: 'live' as const,
      watchlist: [],
      broker: {} as never,
      tagStore: {} as never,
      recovery: {} as never,
    };
    const { config } = applyRuleExperiments(['practice']);

    expect(() => createTradingSystem({ ...live, practice: true })).toThrow(
      'Practice mode is paper only',
    );
    expect(() => createTradingSystem({ ...live, rulesConfig: config })).toThrow(
      'Practice mode is paper only',
    );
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

const DAY = 24 * 60 * 60_000;

/** Synthetic Kite history; `lastDayVolume` sets each stock's previous-day volume. */
function syntheticHistory(lastDayVolume: Record<string, number> = {}) {
  return async (
    symbol: string,
    interval: string,
    from: Date,
    to: Date,
  ): Promise<MinuteBar[]> => {
    const out: MinuteBar[] = [];
    if (interval !== 'day') {
      const step =
        (interval === '15minute' ? 15 : interval === '5minute' ? 5 : 1) *
        60_000;
      const firstDay = Math.floor(from.getTime() / DAY) * DAY;
      for (let d = firstDay; d < to.getTime(); d += DAY) {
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
    for (let t = from.getTime(); t < to.getTime(); t += DAY) {
      const i = out.length;
      const last = t + DAY >= to.getTime();
      out.push({
        start: new Date(t),
        open: 100 + i * 0.1,
        high: 102 + i * 0.1,
        low: 98 + i * 0.1,
        close: 101 + i * 0.1,
        volume: last ? lastDayVolume[symbol] ?? 1_000_000 : 1_000_000,
      });
    }
    return out;
  };
}

const UNIVERSE = ['NSE:TCS', 'NSE:INFY', 'NSE:SBIN', 'NSE:LT'];

function dayHarness(
  at: string,
  extra: Partial<Parameters<typeof createTradingSystem>[0]> = {},
  lastDayVolume: Record<string, number> = {},
) {
  const clock = new SimClock(istTime(at));
  const logger = new RecordingLogger();
  const subscriptions: string[][] = [];
  const candles = new MemoryCandleRepository();
  const system = createTradingSystem({
    clock,
    logger,
    mode: 'paper',
    watchlist: ['NSE:TCS'],
    candles,
    history: {
      bars: syntheticHistory(lastDayVolume),
      minuteBars: async () => [],
    },
    instruments: {
      listInstruments: async () =>
        [...UNIVERSE, 'NSE:NIFTY 50'].map((symbol, i) => ({
          symbol,
          instrumentToken: i + 1,
          tickSize: 0.05,
          lotSize: 1,
        })),
    },
    snapshotStore: new MemorySnapshotStore(),
    levelsStore: new MemoryLevelsStore(),
    dailyStateStore: new MemoryDailyStateStore(),
    circuits,
    sleep: async () => undefined,
    newId: () => 'id',
    feed: {
      subscribe: async (symbols) => {
        subscriptions.push([...symbols]);
      },
    },
    ...extra,
  });
  return { clock, logger, system, subscriptions, candles };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('startDay wiring (regression: stocks stuck DISABLED)', () => {
  it('enables a stock whose levels were computed during startDay', async () => {
    const { system } = dayHarness('08:50:00');
    const levelsReady: string[][] = [];
    system.hub.forModule('orchestrator').on('levels.ready', (e) => {
      levelsReady.push(e.payload.map((l) => l.symbol));
    });

    await system.startDay();

    expect(levelsReady.at(-1)).toContain('NSE:TCS');
    expect(system.signals.stateOf('NSE:TCS')?.state).toBe('IDLE');
    // The executor also needs the levels (stall-at-level exit, M9).
    expect(system.executor.hasLevels('NSE:TCS')).toBe(true);
  });
});

describe('startDay stock selection', () => {
  const universe = (symbols = UNIVERSE) => ({
    load: async () => ({
      source: 'NIFTY100' as const,
      symbols,
      sectors: {
        'NSE:TCS': 'IT',
        'NSE:INFY': 'IT',
        'NSE:SBIN': 'BANK',
        'NSE:LT': 'CONSTRUCTION',
      },
    }),
  });

  it('scans the universe, trades the picks and streams only them plus the index', async () => {
    const { system, subscriptions } = dayHarness(
      '08:50:00',
      { universe: universe() },
      { 'NSE:SBIN': 3_000_000, 'NSE:LT': 2_000_000 },
    );

    await system.startDay();

    expect(system.scanner.selection?.stage).toBe('PRE_MARKET');
    expect(system.picks.slice(0, 2)).toEqual(['NSE:SBIN', 'NSE:LT']);
    expect(subscriptions.at(-1)).toEqual([...system.picks, 'NSE:NIFTY 50']);
    expect(system.symbols).toEqual([...system.picks, 'NSE:NIFTY 50']);
    for (const symbol of system.picks) {
      expect(system.signals.stateOf(symbol)?.state).toBe('IDLE');
    }
  });

  it('scores RSS news for a scanner pick that is not in the configured watchlist', async () => {
    const store = new MemoryScoreStore();
    const named = {
      load: async () => ({
        ...(await universe().load()),
        names: { 'NSE:LT': 'Larsen & Toubro Ltd.' },
      }),
    };
    const { system } = dayHarness('08:50:00', {
      universe: named,
      news: {
        // The RSS gives the company name, not the symbol.
        source: {
          fetch: async () => [
            {
              ...announcement(),
              id: 'rss-lt',
              symbol: '',
              companyName: 'Larsen & Toubro Limited',
              publishedAt: istTime('08:45:00'),
            },
          ],
        },
        llm: { complete: async () => llmJson() },
        store,
      },
    });

    await system.startDay();
    await new Promise((done) => setImmediate(done));
    await system.settle();

    expect(system.picks).toContain('NSE:LT');
    expect(store.saved.map((i) => [i.announcement.id, i.score.symbol])).toEqual(
      [['rss-lt', 'NSE:LT']],
    );
  });

  it('gives the engine the universe sectors for every pick', async () => {
    const withLt = (symbols = UNIVERSE) => ({
      load: async () => ({
        ...(await universe(symbols).load()),
        // LT has no sector anywhere: the only pick the F6 filter cannot see.
        sectors: {
          'NSE:TCS': 'INFORMATION TECHNOLOGY',
          'NSE:INFY': 'INFORMATION TECHNOLOGY',
          'NSE:SBIN': 'FINANCIAL SERVICES',
        },
      }),
    });
    const { system, logger } = dayHarness('08:50:00', {
      universe: withLt(),
      // No sectors.json overrides: sectors come from the universe alone.
      referenceData: {
        sectors: {},
        groups: {},
        events: [],
        asmGsm: { asOf: '2026-12-16', symbols: [] },
      },
    });

    await system.startDay();

    const warning = logger.lines.find(
      (l) =>
        l.message ===
        'Picks without a sector can only trade while nothing else is open',
    );
    expect(system.picks).toContain('NSE:LT');
    expect(warning?.fields?.symbols).toEqual(['NSE:LT']);
  });

  it('takes sectors from the universe when the scanner is off', async () => {
    const { system, logger } = dayHarness('08:50:00', {
      universe: universe(),
      scannerConfig: { ...scannerConfig, enabled: false },
      referenceData: {
        sectors: {},
        groups: {},
        events: [],
        asmGsm: { asOf: '2026-12-16', symbols: [] },
      },
    });

    await system.startDay();

    expect(system.picks.length).toBeGreaterThan(0);
    expect(
      logger.lines.filter((l) => l.message.startsWith('Picks without')),
    ).toEqual([]);
  });

  it('scans only the most-traded stocks when widerPool is on', async () => {
    const { system } = dayHarness(
      '08:50:00',
      {
        universe: universe(),
        scannerConfig: {
          ...scannerConfig,
          widerPool: { ...scannerConfig.widerPool, enabled: true, stocks: 2 },
        },
      },
      { 'NSE:SBIN': 3_000_000, 'NSE:LT': 2_000_000 },
    );
    await system.startDay();
    expect(
      system.scanner.selection?.candidates.map((c) => c.symbol).sort(),
    ).toEqual(['NSE:LT', 'NSE:SBIN']);
  });

  it('re-picks at 09:12 with the pre-open gap and switches the feed', async () => {
    const held: { candles?: MemoryCandleRepository } = {};
    const { clock, system, subscriptions, candles } = dayHarness(
      '08:50:00',
      {
        universe: universe(),
        scannerConfig: { ...scannerConfig, topN: 2 },
        preOpen: {
          // INFY gaps up 4% at the pre-open; the others open flat.
          preOpenQuotes: async (symbols) => {
            const out: Record<string, { lastPrice: number }> = {};
            for (const symbol of symbols) {
              const [prev] = await (
                held.candles as MemoryCandleRepository
              ).readDaily(symbol, '2026-12-17', 1);
              out[symbol] = {
                lastPrice: prev.close * (symbol === 'NSE:INFY' ? 1.04 : 1),
              };
            }
            return out;
          },
        },
      },
      { 'NSE:SBIN': 3_000_000, 'NSE:LT': 2_000_000 },
    );
    held.candles = candles;

    await system.startDay();
    expect(system.picks).toEqual(['NSE:SBIN', 'NSE:LT']);
    expect(subscriptions.at(-1)).toEqual([
      'NSE:SBIN',
      'NSE:LT',
      'NSE:NIFTY 50',
    ]);

    clock.advanceTo(istTime('09:12:00'));
    for (let i = 0; i < 50 && system.picks.includes('NSE:LT'); i += 1) {
      await flush();
    }

    expect(system.scanner.selection?.stage).toBe('PRE_OPEN');
    expect(system.picks).toEqual(['NSE:SBIN', 'NSE:INFY']);
    expect(subscriptions.at(-1)).toEqual([
      'NSE:SBIN',
      'NSE:INFY',
      'NSE:NIFTY 50',
    ]);
    expect(system.signals.stateOf('NSE:INFY')?.state).toBe('IDLE');
  });

  it('resumes saved picks after a restart instead of scanning again', async () => {
    const load = jest.fn(universe().load);
    const selections = new MemorySelectionStore();
    selections.saved.set('2026-12-17', {
      stage: 'PRE_OPEN',
      selected: ['NSE:INFY'],
    });
    const { system, subscriptions } = dayHarness('11:00:00', {
      universe: { load },
      selections,
    });

    await system.startDay();

    // Loaded once for the day's sectors only; the saved picks are kept.
    expect(load).toHaveBeenCalledTimes(1);
    expect(system.picks).toEqual(['NSE:INFY']);
    expect(subscriptions.at(-1)).toEqual(['NSE:INFY', 'NSE:NIFTY 50']);
  });

  it('falls back to the watchlist when the universe cannot be loaded', async () => {
    const { system, logger } = dayHarness('08:50:00', {
      universe: {
        load: async () => {
          throw new Error('ind_nifty100list.csv: no such file');
        },
      },
    });

    await system.startDay();

    expect(system.picks).toEqual(['NSE:TCS']);
    expect(
      logger.lines.some(
        (l) =>
          l.level === 'warn' &&
          l.message.startsWith(
            'Trading the MARKET_DATA_WATCHLIST stocks today',
          ),
      ),
    ).toBe(true);
  });

  it('keeps streaming a stock with an open position even when it is not picked', async () => {
    const { system, subscriptions } = dayHarness('08:50:00', {
      universe: universe(['NSE:INFY', 'NSE:SBIN', 'NSE:LT']),
    });
    jest.spyOn(system.executor, 'openSymbols').mockReturnValue(['NSE:TCS']);

    await system.startDay();

    expect(system.picks).not.toContain('NSE:TCS');
    expect(subscriptions.at(-1)).toContain('NSE:TCS');
    expect(system.symbols).toContain('NSE:TCS');
  });
});
