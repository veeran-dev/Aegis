import { RecordingLogger } from '../../test/mocks/memoryEventStore';
import { SimClock } from '../clock/simClock';
import type { Announcement, NewsScore } from '../types/news';
import { readMissedNews } from './missedNews';

const at = (day: number, time: string) =>
  new Date(`2026-12-${day}T${time}+05:30`);
const filing = (symbol: string, publishedAt: Date, subject = 'Fire at plant') =>
  ({
    id: `${symbol}-${publishedAt.getTime()}`,
    exchange: 'NSE',
    symbol,
    companyName: symbol,
    subject,
    publishedAt,
  } as Announcement);
const scoreOf = (a: Announcement, symbol: string) =>
  ({
    announcementId: a.id,
    symbol,
    publishedAt: a.publishedAt,
  } as NewsScore);

function setup(filings: () => Promise<Announcement[]>, stored: NewsScore[]) {
  const delivered: string[] = [];
  const saved: string[] = [];
  const clock = new SimClock(at(30, '08:50:00'));
  const deps = {
    clock,
    store: {
      knownIds: async () => new Set<string>(),
      scoresSince: async () => stored,
      save: async ({ announcement }: { announcement: Announcement }) => {
        saved.push(announcement.id);
      },
    },
    scorer: {
      score: async (a: Announcement, symbol: string) => ({
        score: scoreOf(a, symbol),
        rawResponse: '{}',
      }),
    },
    filings: jest.fn(filings),
    deliver: (s: NewsScore) => delivered.push(s.announcementId),
    logger: new RecordingLogger(),
    config: { missedNewsAttempts: 2, missedNewsRetryMs: 1_000 },
  };
  return { deps, delivered, saved, clock };
}
const HELD = { instrument: 'NSE:LODHA', since: at(29, '15:20:00') };

describe('readMissedNews', () => {
  it('scores the filings nobody saw, for the held stocks only', async () => {
    const seen = filing('LODHA', at(29, '15:25:00'));
    const night = filing('LODHA', at(29, '19:00:00'));
    const h = setup(
      async () => [
        seen,
        night,
        filing('LODHA', at(29, '15:00:00')),
        filing('LODHA', at(29, '20:00:00'), 'Newspaper Publication'),
        // The live news reads the current day itself.
        filing('LODHA', at(30, '08:00:00')),
        filing('TCS', at(29, '19:00:00')),
      ],
      [{ ...scoreOf(seen, 'NSE:LODHA'), announcementId: 'rss-id' }],
    );
    await expect(readMissedNews([HELD], h.deps)).resolves.toBeUndefined();
    expect(h.delivered).toEqual(['rss-id', night.id]);
    expect(h.saved).toEqual([night.id]);
  });

  it('asks NSE nothing when only today can be missing', async () => {
    const h = setup(async () => [], []);
    await readMissedNews([], h.deps);
    await readMissedNews([{ ...HELD, since: at(30, '00:00:00') }], h.deps);
    expect(h.deps.filings).not.toHaveBeenCalled();
  });

  it('tries again, then says that news is missing', async () => {
    const h = setup(async () => {
      throw new Error('HTTP 403');
    }, []);
    const done = readMissedNews([HELD], h.deps);
    await new Promise((resolve) => setImmediate(resolve));
    h.clock.advanceTo(at(30, '08:50:02'));
    await expect(done).resolves.toContain('news from that time is missing');
    expect(h.deps.filings).toHaveBeenCalledTimes(2);
  });
});
