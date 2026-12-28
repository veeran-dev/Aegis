import { SimClock } from '../clock/simClock';
import { InProcessBus } from '../bus/inProcessBus';
import { rules } from '../config/rules';
import { scannerConfig } from '../config/scanner';
import { RecordingLogger } from '../../test/mocks/memoryEventStore';
import { istTime } from '../../test/factories/risk';
import type { DailyCandle } from '../types/candle';
import type { WatchlistSelection } from '../types/scanner';
import type { CorporateAction, PreOpenSource } from './ports';
import { Scanner, type ScannerDeps } from './scanner';

const history = (symbol: string, volume: number): DailyCandle[] =>
  Array.from({ length: 20 }, (_, i) => ({
    symbol,
    tradeDate: `2026-11-${String(i + 1).padStart(2, '0')}`,
    open: 1000,
    high: 1015,
    low: 985,
    close: 1000,
    volume: i === 19 ? volume : 1_000_000,
  }));

function setup(at: string, overrides: Partial<ScannerDeps> = {}) {
  const clock = new SimClock(istTime(at));
  const logger = new RecordingLogger();
  const bus = new InProcessBus(clock, 'paper', logger);
  const selections: WatchlistSelection[] = [];
  bus.forModule('signal-engine').on('watchlist.selected', (e) => {
    selections.push(e.payload);
  });
  const alerts: string[] = [];
  const volumes: Record<string, number> = {
    'NSE:A': 3_000_000,
    'NSE:B': 2_000_000,
    'NSE:C': 1_000_000,
  };
  const scanner = new Scanner({
    clock,
    bus: bus.forModule('scanner'),
    daily: {
      readDaily: async (symbol: string) => history(symbol, volumes[symbol]),
    },
    news: { effectiveScore: () => 0 },
    sectors: {},
    restricted: [],
    logger,
    alert: (_level, message) => alerts.push(message),
    config: { ...scannerConfig, topN: 2 },
    ...overrides,
  });
  return { clock, scanner, selections, alerts, logger };
}

const universe = { symbols: ['NSE:A', 'NSE:B', 'NSE:C'] };

describe('Scanner', () => {
  it('ranks pre-market without quotes, and pre-open with the gap', async () => {
    const preOpen: PreOpenSource = {
      preOpenQuotes: jest.fn(async () => ({
        'NSE:A': { lastPrice: 1000 },
        'NSE:B': { lastPrice: 1000 },
        'NSE:C': { lastPrice: 1030 }, // 3% gap moves C up
      })),
    };
    const { clock, scanner, selections } = setup('08:40:00', { preOpen });

    const first = await scanner.run('PRE_MARKET', universe);
    expect(first).toMatchObject({
      stage: 'PRE_MARKET',
      selected: ['NSE:A', 'NSE:B'],
    });
    expect(preOpen.preOpenQuotes).not.toHaveBeenCalled();

    clock.advanceTo(istTime('09:12:00'));
    const second = await scanner.run('PRE_OPEN', universe);
    expect(preOpen.preOpenQuotes).toHaveBeenCalledWith(universe.symbols);
    expect(second?.selected).toContain('NSE:C');
    expect(
      second?.candidates.find((c) => c.symbol === 'NSE:C')?.gapPct,
    ).toBeCloseTo(3, 6);
    expect(selections.map((s) => s.stage)).toEqual(['PRE_MARKET', 'PRE_OPEN']);
    expect(scanner.selection?.stage).toBe('PRE_OPEN');
  });

  it('applies the daily-movers rule only while it is switched on', async () => {
    const dailyMovers = { ...rules.dailyMovers, minRangePct: 3.5 };
    const run = (enabled: boolean) =>
      setup('08:40:00', {
        dailyMovers: { ...dailyMovers, enabled },
      }).scanner.run('PRE_MARKET', universe);
    expect((await run(false))?.selected).toHaveLength(2);
    const strict = await run(true);
    expect(strict?.selected).toEqual([]);
    expect(strict?.candidates[0].excludedReason).toContain('moved 3.5%');
  });

  it('uses universe sectors for the cap, with data-ref sectors taking priority', async () => {
    const { scanner } = setup('09:20:00', {
      sectors: { 'NSE:B': 'IT' },
      config: { ...scannerConfig, topN: 3, maxPerSector: 1 },
    });
    const selection = await scanner.run('PRE_OPEN', {
      ...universe,
      sectors: { 'NSE:A': 'BANK', 'NSE:B': 'BANK', 'NSE:C': 'BANK' },
    });
    // A and C share BANK (cap 1); B is IT per data-ref.
    expect(selection?.selected).toEqual(['NSE:A', 'NSE:B']);
  });

  it('applies the group cap from data-ref groups', async () => {
    const { scanner } = setup('09:20:00', {
      groups: { 'NSE:A': 'ADANI', 'NSE:B': 'ADANI' },
      config: { ...scannerConfig, topN: 3, maxPerGroup: 1 },
    });
    const selection = await scanner.run('PRE_OPEN', universe);
    const skipped = selection?.candidates.filter((c) =>
      c.skippedReason?.startsWith('group ADANI'),
    );
    expect(skipped).toHaveLength(1);
    expect(selection?.selected).toHaveLength(2);
  });

  it('warns when sectors.json uses names the universe file does not', async () => {
    const { scanner, alerts } = setup('09:20:00', {
      sectors: { 'NSE:A': 'BANK' },
    });
    await scanner.run('PRE_OPEN', {
      ...universe,
      sectors: { 'NSE:B': 'FINANCIAL SERVICES', 'NSE:C': 'FINANCIAL SERVICES' },
    });
    expect(alerts.join('\n')).toContain(
      'sectors.json uses sector names the universe file does not: BANK',
    );
  });

  it('does not warn when the names match', async () => {
    const { scanner, alerts } = setup('09:20:00', {
      sectors: { 'NSE:A': 'FINANCIAL SERVICES' },
    });
    await scanner.run('PRE_OPEN', {
      ...universe,
      sectors: { 'NSE:B': 'FINANCIAL SERVICES' },
    });
    expect(alerts.join('\n')).not.toContain('sectors.json');
  });

  it('schedules the pre-open stage at 09:12 and can cancel it', () => {
    const { clock, scanner } = setup('08:40:00');
    const fired = jest.fn();
    expect(scanner.isBeforePreOpen()).toBe(true);
    scanner.schedulePreOpen(fired);
    clock.advanceTo(istTime('09:11:59'));
    expect(fired).not.toHaveBeenCalled();
    clock.advanceTo(istTime('09:12:00'));
    expect(fired).toHaveBeenCalledTimes(1);

    const again = setup('08:40:00');
    const cancelled = jest.fn();
    again.scanner.schedulePreOpen(cancelled);
    again.scanner.stop();
    again.clock.advanceTo(istTime('09:30:00'));
    expect(cancelled).not.toHaveBeenCalled();
    expect(again.scanner.isBeforePreOpen()).toBe(false);
  });

  it('ranks without gaps when pre-open quotes fail', async () => {
    const { scanner, logger } = setup('09:20:00', {
      preOpen: {
        preOpenQuotes: async () => {
          throw new Error('TokenException');
        },
      },
    });
    const selection = await scanner.run('PRE_OPEN', universe);
    expect(selection?.selected).toEqual(['NSE:A', 'NSE:B']);
    expect(logger.lines.map((l) => l.message)).toContain(
      'Pre-open quotes unavailable; ranking without gap',
    );
  });

  it('excludes stocks whose daily candles cannot be read and alerts when none qualify', async () => {
    const { scanner, alerts } = setup('09:20:00', {
      daily: {
        readDaily: async () => {
          throw new Error('db down');
        },
      },
    });
    const selection = await scanner.run('PRE_OPEN', universe);
    expect(selection?.selected).toEqual([]);
    expect(selection?.candidates.every((c) => c.excludedReason)).toBe(true);
    expect(alerts[0]).toContain('selected no stocks');
  });

  describe('split and bonus days', () => {
    const NAMES: Record<string, string> = {
      'A Limited': 'NSE:A',
      'B Limited': 'NSE:B',
    };
    const source = (fetch: () => Promise<CorporateAction[]>) => ({
      corporateActions: { fetch },
      symbolForCompany: (name: string) => NAMES[name],
    });

    it('excludes a stock on its ex-date, but not dividends or other days', async () => {
      const { scanner } = setup(
        '09:20:00',
        source(async () => [
          {
            companyName: 'A Limited',
            exDate: '2026-12-17',
            purpose: 'BONUS 2:1',
          },
          {
            companyName: 'B Limited',
            exDate: '2026-12-17',
            purpose: 'INTERIM DIVIDEND - RS 2 PER SHARE',
          },
          {
            companyName: 'B Limited',
            exDate: '2026-12-18',
            purpose: 'BONUS 1:1',
          },
          {
            companyName: 'Unknown',
            exDate: '2026-12-17',
            purpose: 'BONUS 1:1',
          },
        ]),
      );
      const selection = await scanner.run('PRE_OPEN', universe);
      expect(selection?.selected).toEqual(['NSE:B', 'NSE:C']);
      expect(
        selection?.candidates.find((c) => c.symbol === 'NSE:A')?.excludedReason,
      ).toBe('ex-date today: BONUS 2:1');
    });

    it('still scans, with a warning, when the feed is unavailable', async () => {
      const { scanner, alerts } = setup(
        '09:20:00',
        source(async () => {
          throw new Error('HTTP 403');
        }),
      );
      const selection = await scanner.run('PRE_OPEN', universe);
      expect(selection?.selected).toEqual(['NSE:A', 'NSE:B']);
      expect(alerts.join('\n')).toContain(
        'Split and bonus days not checked today: HTTP 403',
      );
    });
  });

  it('excludes stocks whose average range cannot reach the smallest target', async () => {
    const quiet = history('NSE:A', 3_000_000).map((c) => ({
      ...c,
      high: 1007.5,
      low: 992.5,
    }));
    const { scanner } = setup('09:20:00', {
      daily: { readDaily: async () => quiet },
    });
    const selection = await scanner.run('PRE_OPEN', universe);
    expect(selection?.selected).toEqual([]);
    expect(selection?.candidates[0].excludedReason).toMatch(
      /^average range 1\.50% below 2x the smallest target \(1\.0\d%\)$/,
    );
  });
});

describe('Scanner.pool', () => {
  it('keeps every stock while widerPool is off (the default)', async () => {
    const { scanner } = setup('08:40:00');
    expect(scannerConfig.widerPool.enabled).toBe(false);
    expect(await scanner.pool(universe.symbols)).toEqual(universe.symbols);
  });

  it('keeps the most-traded stocks when widerPool is on', async () => {
    const { scanner } = setup('08:40:00', {
      config: {
        ...scannerConfig,
        widerPool: { ...scannerConfig.widerPool, enabled: true, stocks: 2 },
      },
    });
    expect(await scanner.pool(universe.symbols)).toEqual(['NSE:A', 'NSE:B']);
  });
});
