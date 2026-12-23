import { SimClock } from '../clock/simClock';
import { RecordingLogger } from '../../test/mocks/memoryEventStore';
import type { HistoryBarSource, HistoryInterval, MinuteBar } from './backfill';
import { MemoryCandleRepository } from './candleRepository';
import { HistoryLoader } from './historyLoader';
import { RateLimiter } from './rateLimiter';

const ist = (time: string, date = '2026-12-17') =>
  new Date(`${date}T${time}.000+05:30`);

function bar(start: Date, price: number): MinuteBar {
  return {
    start,
    open: price,
    high: price + 1,
    low: price - 1,
    close: price + 0.5,
    volume: 100,
  };
}

/** Deterministic exchange history: one bar per interval slot on trading days. */
function fakeSource(
  tradingDays: string[],
  options: { failFor?: string; emptyDaily?: string } = {},
): HistoryBarSource & { calls: Array<[string, HistoryInterval]> } {
  const calls: Array<[string, HistoryInterval]> = [];
  return {
    calls,
    async bars(symbol, interval, from, to) {
      calls.push([symbol, interval]);
      if (symbol === options.failFor) throw new Error('kite down');
      if (interval === 'day' && symbol === options.emptyDaily) return [];
      const out: MinuteBar[] = [];
      for (const day of tradingDays) {
        if (interval === 'day') {
          out.push(bar(ist('00:00:00', day), 100));
          continue;
        }
        const step = interval === '5minute' ? 5 : 15;
        for (let m = 0; m < 375; m += step) {
          out.push(
            bar(new Date(ist('09:15:00', day).getTime() + m * 60_000), 100),
          );
        }
      }
      return out.filter((b) => b.start >= from && b.start < to);
    },
  };
}

function setup(source: HistoryBarSource) {
  const clock = new SimClock(ist('08:00:00'));
  const repository = new MemoryCandleRepository();
  const alerts: string[] = [];
  const logger = new RecordingLogger();
  const loader = new HistoryLoader({
    clock,
    source,
    candles: repository,
    daily: repository,
    logger,
    alert: (_level, message) => alerts.push(message),
    sleep: async () => undefined,
  });
  return { loader, repository, alerts, logger };
}

const DAYS = [
  '2026-12-09',
  '2026-12-10',
  '2026-12-11',
  '2026-12-14',
  '2026-12-15',
  '2026-12-16',
];

describe('HistoryLoader', () => {
  it('stores daily candles and the previous trading days of 5m and 15m', async () => {
    const { loader, repository } = setup(fakeSource([...DAYS, '2026-12-17']));

    const results = await loader.ensure(['NSE:TCS']);

    expect(results).toEqual([{ symbol: 'NSE:TCS', ok: true }]);
    const daily = await repository.readDaily('NSE:TCS', '2026-12-17', 60);
    expect(daily.map((d) => d.tradeDate)).toEqual(DAYS); // today excluded
    const five = repository.all('5m');
    // All six earlier sessions: within the 10 kept for the volume baseline.
    expect(
      new Set(five.map((c) => c.start.toISOString().slice(0, 10))),
    ).toEqual(new Set(DAYS));
    expect(five).toHaveLength(6 * 75);
    expect(repository.all('15m')).toHaveLength(6 * 25);
    expect(five.every((c) => c.source === 'backfill' && !c.dirty)).toBe(true);
    expect(five[0].end.getTime() - five[0].start.getTime()).toBe(5 * 60_000);
  });

  it('is idempotent', async () => {
    const { loader, repository } = setup(fakeSource(DAYS));

    await loader.ensure(['NSE:TCS']);
    await loader.ensure(['NSE:TCS']);

    expect(repository.all('5m')).toHaveLength(6 * 75);
  });

  it('keeps at most the volume-baseline sessions (10), never today', async () => {
    const many = [
      '2026-11-30',
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
      '2026-12-04',
      '2026-12-07',
      '2026-12-08',
      ...DAYS,
    ];
    const { loader, repository } = setup(fakeSource([...many, '2026-12-17']));

    await loader.ensure(['NSE:TCS']);

    const days = [
      ...new Set(
        repository.all('5m').map((c) => c.start.toISOString().slice(0, 10)),
      ),
    ].sort();
    expect(days).toEqual(many.slice(-10));
  });

  it('alerts for a failing symbol and still loads the others', async () => {
    const { loader, repository, alerts } = setup(
      fakeSource(DAYS, { failFor: 'NSE:BAD' }),
    );

    const results = await loader.ensure(['NSE:BAD', 'NSE:TCS']);

    expect(results).toEqual([
      { symbol: 'NSE:BAD', ok: false },
      { symbol: 'NSE:TCS', ok: true },
    ]);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toContain('NSE:BAD');
    expect(repository.all('5m').every((c) => c.symbol === 'NSE:TCS')).toBe(
      true,
    );
  });

  it('treats an empty daily response as a failure instead of storing nothing silently', async () => {
    const { loader, alerts } = setup(
      fakeSource(DAYS, { emptyDaily: 'NSE:TCS' }),
    );

    const results = await loader.ensure(['NSE:TCS']);

    expect(results[0].ok).toBe(false);
    expect(alerts[0]).toContain('no daily candles');
  });

  it.each([
    [
      { error_type: 'InputException', message: 'Historical data unavailable' },
      'InputException: Historical data unavailable',
    ],
    [{ message: 'Historical data unavailable' }, 'Historical data unavailable'],
    [{ message: 503 }, '{"message":503}'],
    [{}, 'unknown error object'],
    [new Error('kite down'), 'kite down'],
    ['connection closed', 'connection closed'],
  ])(
    'reports history rejection %p in logs and alerts',
    async (error, reason) => {
      const source = fakeSource(DAYS);
      const bars = source.bars;
      source.bars = async (symbol, ...args) => {
        if (symbol === 'NSE:M&M') throw error;
        return bars(symbol, ...args);
      };
      const { loader, alerts, logger } = setup(source);

      const results = await loader.ensure(['NSE:M&M', 'NSE:TCS']);

      expect(results).toEqual([
        { symbol: 'NSE:M&M', ok: false },
        { symbol: 'NSE:TCS', ok: true },
      ]);
      expect(alerts).toEqual([`History load failed for NSE:M&M: ${reason}`]);
      expect(logger.lines).toContainEqual({
        level: 'error',
        message: 'History load failed',
        fields: {
          symbol: 'NSE:M&M',
          reason,
          correlationId: 'history:NSE:M&M',
        },
      });
    },
  );
});

describe('HistoryLoader.ensureDaily', () => {
  it('fetches daily history only for symbols not yet up to date', async () => {
    const source = fakeSource(DAYS);
    const { loader } = setup(source);

    const first = await loader.ensureDaily(['NSE:A', 'NSE:B'], '2026-12-16');
    expect(first).toEqual(['NSE:A', 'NSE:B']);
    expect(source.calls).toEqual([
      ['NSE:A', 'day'],
      ['NSE:B', 'day'],
    ]);

    source.calls.length = 0;
    const second = await loader.ensureDaily(
      ['NSE:A', 'NSE:B', 'NSE:C'],
      '2026-12-16',
    );
    expect(second).toEqual(['NSE:A', 'NSE:B', 'NSE:C']);
    expect(source.calls).toEqual([['NSE:C', 'day']]);
  });

  it('leaves out a symbol whose history fails and keeps going', async () => {
    const { loader, logger } = setup(fakeSource(DAYS, { failFor: 'NSE:B' }));

    const ready = await loader.ensureDaily(
      ['NSE:A', 'NSE:B', 'NSE:C'],
      '2026-12-16',
    );

    expect(ready).toEqual(['NSE:A', 'NSE:C']);
    expect(logger.lines.map((l) => l.message)).toContain(
      'Universe daily history unavailable',
    );
  });
});

describe('RateLimiter', () => {
  it('spaces calls to at most N per second using the clock', async () => {
    const clock = new SimClock(ist('08:00:00'));
    const starts: number[] = [];
    const limiter = new RateLimiter(clock, 3, async (ms) => {
      clock.advanceBy(ms);
    });

    for (let i = 0; i < 4; i += 1) {
      await limiter.acquire();
      starts.push(clock.now().getTime());
    }

    const gaps = starts.slice(1).map((t, i) => t - starts[i]);
    expect(gaps.every((gap) => gap >= 1000 / 3 - 1)).toBe(true);
  });

  it('rejects a non-positive rate', () => {
    expect(() => new RateLimiter(new SimClock(ist('08:00:00')), 0)).toThrow(
      RangeError,
    );
  });
});
