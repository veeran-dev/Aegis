import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CandleCache,
  dateChunks,
  groupByDay,
  LoginExpiredError,
} from './candleCache';

const row = (date: string) => ({
  date,
  open: 1,
  high: 2,
  low: 0.5,
  close: 1.5,
  volume: 10,
});

describe('dateChunks', () => {
  it('covers the period without gaps, 200 days at a time', () => {
    expect(dateChunks('2024-10-17', '2025-05-05')).toEqual([
      ['2024-10-17', '2025-05-04'],
      ['2025-05-05', '2025-05-05'],
    ]);
  });
});

describe('groupByDay', () => {
  it('groups by IST day and drops candles outside the session', () => {
    expect(
      groupByDay([
        row('2026-12-22T09:00:00+0530'),
        row('2026-12-22T09:15:00+0530'),
        row('2026-12-22T15:30:00+0530'),
        row('2026-12-23T09:15:00+0530'),
      ]),
    ).toEqual({
      '2026-12-22': [['09:15', 1, 2, 0.5, 1.5, 10]],
      '2026-12-23': [['09:15', 1, 2, 0.5, 1.5, 10]],
    });
  });

  it('rejects invalid answers', () => {
    expect(() => groupByDay({})).toThrow('invalid candles');
    expect(() => groupByDay([{ date: 'x' }])).toThrow('invalid candle');
  });
});

describe('CandleCache', () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'candles-'));
  });
  afterEach(() => rm(directory, { recursive: true, force: true }));
  const wait = async () => undefined;

  it('downloads once, then reads from disk', async () => {
    const getHistoricalData = jest.fn(async () => [
      row('2026-12-22T09:15:00+0530'),
    ]);
    const online = new CandleCache({
      directory,
      client: { getHistoricalData },
      wait,
    });
    const offline = new CandleCache({ directory, client: undefined, wait });
    const read = (cache: CandleCache) =>
      cache.days('M&M', 1, '2026-12-01', '2026-12-23');

    expect(await read(offline)).toBeUndefined();
    const days = await read(online);
    expect(Object.keys(days ?? {})).toEqual(['2026-12-22']);
    expect(await read(offline)).toEqual(days);
    await read(online);
    expect(getHistoricalData).toHaveBeenCalledTimes(1);
  });

  it('retries a failed request, but not an expired login', async () => {
    const flaky = jest
      .fn()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValue([]);
    const expired = jest
      .fn()
      .mockRejectedValue({ error_type: 'TokenException' });
    const load = (getHistoricalData: jest.Mock, symbol: string) =>
      new CandleCache({ directory, client: { getHistoricalData }, wait }).days(
        symbol,
        1,
        '2026-12-01',
        '2026-12-23',
      );

    expect(await load(flaky, 'A')).toEqual({});
    expect(flaky).toHaveBeenCalledTimes(2);
    await expect(load(expired, 'B')).rejects.toThrow(LoginExpiredError);
    expect(expired).toHaveBeenCalledTimes(1);
  });
});
