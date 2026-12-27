import { downloadCandles, type HistoryClient } from './candleDownload';

const row = (date: string, close = 101) => ({
  date,
  open: 100,
  high: 102,
  low: 99,
  close,
  volume: 10,
});

function download(answer: (interval: string) => unknown) {
  const calls: string[] = [];
  const client: HistoryClient = {
    getHistoricalData: async (token, interval, from, to) => {
      calls.push(
        `${token} ${interval} ${from.slice(0, 10)} ${to.slice(0, 10)}`,
      );
      return answer(interval);
    },
  };
  const wait = jest.fn(async () => undefined);
  const result = downloadCandles({
    client,
    tokens: new Map([['NSE:TCS', 7]]),
    from: '2026-09-01',
    to: '2026-12-01',
    wait,
  });
  return { result, calls, wait };
}

describe('downloadCandles', () => {
  it('splits minutes into 60-day requests without gaps and waits before each', async () => {
    const { result, calls, wait } = download(() => []);
    await result;
    expect(calls).toEqual([
      '7 minute 2026-09-01 2026-10-30',
      '7 minute 2026-10-31 2026-12-01',
      '7 day 2026-02-13 2026-12-01',
    ]);
    expect(wait).toHaveBeenCalledTimes(3);
  });

  it('groups by IST day and keeps only the regular session', async () => {
    const { result } = download((interval) =>
      interval === 'day'
        ? [row('2026-12-01T00:00:00+0530', 105)]
        : [
            row('2026-12-01T09:14:00+0530'),
            row('2026-12-01T09:15:00+0530'),
            row('2026-12-01T15:29:00+0530'),
            row('2026-12-01T15:30:00+0530'),
          ],
    );
    const file = await result;
    expect(file['NSE:TCS'].daily).toEqual([
      ['2026-12-01', 100, 102, 99, 105, 10],
    ]);
    // Both minute requests return the same rows here, so each appears twice.
    expect(file['NSE:TCS'].min['2026-12-01'].map((b) => b[0])).toEqual([
      '09:15',
      '15:29',
      '09:15',
      '15:29',
    ]);
  });

  it.each([
    ['a non-list', { status: 'error' }],
    ['a broken candle', [{ ...row('2026-12-01T09:15:00+0530'), close: null }]],
  ])('rejects %s', async (_name, answer) => {
    await expect(download(() => answer).result).rejects.toThrow(/invalid/);
  });
});
