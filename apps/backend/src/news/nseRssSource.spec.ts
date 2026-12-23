import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NseRssAnnouncementSource, parseNseRss } from './nseRssSource';

const SAMPLE = readFileSync(
  join(__dirname, '../../test/fixtures/nse-announcements-rss.xml'),
  'utf8',
);

describe('parseNseRss (NSE announcements RSS)', () => {
  it('reads company, subject, text and IST time from each item', () => {
    const [hfcl] = parseNseRss(SAMPLE);
    expect(hfcl).toMatchObject({
      exchange: 'NSE',
      symbol: '',
      companyName: 'HFCL Limited',
      subject: 'Updates',
      publishedAt: new Date('2026-12-23T02:57:04.000Z'),
    });
    expect(hfcl.body).toMatch(
      /^HFCL Limited has informed the Exchange regarding/,
    );
    expect(hfcl.body).not.toContain('|SUBJECT');
    expect(hfcl.id).toMatch(/^[0-9a-f]{32}$/);
  });

  it('takes a symbol from a "SYMBOL  :" prefix and strips it from the text', () => {
    const etf = parseNseRss(SAMPLE)[1];
    expect(etf.symbol).toBe('SBIPVTBNK');
    expect(etf.subject).toBe('Declaration of NAV');
    expect(etf.body).toMatch(/^SBI Funds Management Limited/);
  });

  it('decodes XML entities', () => {
    const mm = parseNseRss(SAMPLE)[2];
    expect(mm.companyName).toBe('Mahindra & Mahindra Limited');
    expect(mm.body).toContain("'Press Release'");
  });

  it('skips items without a valid date and gives stable ids', () => {
    const first = parseNseRss(SAMPLE);
    expect(first.map((a) => a.companyName)).not.toContain(
      'Broken Item Limited',
    );
    expect(parseNseRss(SAMPLE).map((a) => a.id)).toEqual(
      first.map((a) => a.id),
    );
    expect(new Set(first.map((a) => a.id)).size).toBe(first.length);
    expect(parseNseRss('<html>blocked</html>')).toEqual([]);
  });
});

describe('NseRssAnnouncementSource', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  const respond = (status: number, body: string) => {
    global.fetch = jest.fn(async () => new Response(body, { status }));
  };

  it('fetches and parses the feed', async () => {
    respond(200, SAMPLE);
    const items = await new NseRssAnnouncementSource(
      'https://feed.test',
    ).fetch();
    expect(items).toHaveLength(3);
    expect(global.fetch).toHaveBeenCalledWith(
      'https://feed.test',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('reports HTTP errors and non-RSS answers', async () => {
    respond(403, 'Access Denied');
    await expect(new NseRssAnnouncementSource().fetch()).rejects.toThrow(
      'NSE announcements RSS returned HTTP 403',
    );
    respond(200, '<html>maintenance</html>');
    await expect(new NseRssAnnouncementSource().fetch()).rejects.toThrow(
      'something other than RSS',
    );
  });

  it('names a timeout plainly', async () => {
    global.fetch = jest.fn(async () => {
      throw Object.assign(new Error('aborted'), { name: 'TimeoutError' });
    });
    await expect(new NseRssAnnouncementSource().fetch()).rejects.toThrow(
      /NSE announcements RSS timed out after \d+ms/,
    );
  });
});
