import { SimClock } from '../clock/simClock';
import { fetchFilings } from './filings';
import { refreshForToday, type MorningDeps } from './morning';

const TODAY = '2026-12-30';
const at = (time: string, day = TODAY) => new Date(`${day}T${time}:00+05:30`);
const EVENING = at('18:40', '2026-12-29');
const good = { tradeDate: TODAY, saved: true, missing: [] };

function setup(over: Partial<MorningDeps> = {}, now = at('08:30')) {
  const clock = new SimClock(now);
  const make = jest.fn(async (): ReturnType<MorningDeps['make']> => good);
  const deps = { clock, make, savedAt: async () => EVENING, ...over };
  return { clock, make, line: refreshForToday(deps) };
}

describe('the new list in the morning', () => {
  it('replaces the list of the evening', async () => {
    const h = setup();
    expect(await h.line).toContain('New list for today saved');
    expect(h.make).toHaveBeenCalledWith(true);
  });

  it('takes an incomplete list only when there is no other', async () => {
    const make = jest.fn(
      async (): ReturnType<MorningDeps['make']> => ({
        ...good,
        missing: ['AI view'],
      }),
    );
    const h = setup({ savedAt: async () => undefined, make });
    expect(await h.line).toContain('without AI view');
    expect(make).toHaveBeenCalledWith(false);
  });

  it.each<[string, MorningDeps['make']]>([
    [
      'lacks news',
      async () => ({ ...good, saved: false, missing: ['news' as const] }),
    ],
    [
      'is for 2026-12-29',
      async () => ({ ...good, saved: false, tradeDate: '2026-12-29' }),
    ],
    [
      'NSE is down',
      async () => {
        throw new Error('NSE is down');
      },
    ],
  ])('says so and keeps the saved list: %s', async (why, make) => {
    const line = await setup({ make }).line;
    expect(line).toContain('NOT REFRESHED');
    expect(line).toContain(why);
    expect(line).toContain('Today uses the list made 2026-12-29 18:40');
  });

  it('says when there is no list at all', async () => {
    const h = setup({
      savedAt: async () => undefined,
      make: async () => ({ ...good, tradeDate: '2026-12-31' }),
    });
    expect(await h.line).toContain('no daily pick is traded');
  });

  it('does not hold up the start for longer than the limit', async () => {
    const h = setup({ make: () => new Promise(() => undefined) });
    await new Promise(setImmediate);
    h.clock.advanceBy(300_000);
    expect(await h.line).toContain('within 5 minutes');
  });

  it.each([
    ['09:04', EVENING, 1],
    ['09:05', EVENING, 0],
    ['10:12', EVENING, 0],
    ['08:30', at('07:46'), 0],
    ['08:30', at('07:45'), 1],
  ])('at %s with a list of %s makes %i', async (now, saved, times) => {
    const h = setup({ savedAt: async () => saved }, at(now));
    await h.line;
    expect(h.make).toHaveBeenCalledTimes(times);
  });
});

describe('filings by date', () => {
  const answer = (body: unknown, status = 200) =>
    jest.fn(async () => new Response(JSON.stringify(body), { status }));
  const fetchWith = (get: jest.Mock) =>
    fetchFilings(at('08:30', '2026-12-27'), at('08:30'), get as typeof fetch);

  it('asks for every day since then, last evening included', async () => {
    const get = answer([
      {
        symbol: 'TCS',
        sm_name: 'Tata Consultancy Services Limited',
        desc: 'Outcome of Board Meeting',
        attchmntText: 'Results',
        an_dt: '29-Dec-2026 21:04:00',
      },
    ]);
    expect(await fetchWith(get)).toMatchObject([
      { symbol: 'TCS', publishedAt: new Date('2026-12-29T21:04:00+05:30') },
    ]);
    const url = String((get.mock.calls as unknown[][])[0][0]);
    expect(url).toContain('index=equities');
    expect(url).toContain('from_date=27-12-2026&to_date=30-12-2026');
  });

  it('treats an error or an empty answer as a failure', async () => {
    await expect(fetchWith(answer([], 403))).rejects.toThrow('HTTP 403');
    await expect(fetchWith(answer([]))).rejects.toThrow('empty');
  });
});
