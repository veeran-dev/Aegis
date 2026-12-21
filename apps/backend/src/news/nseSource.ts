import { z } from 'zod';
import type { Announcement } from '../types/news';
import type { AnnouncementSource } from './ports';
import { createHash } from 'node:crypto';
import { newsConfig } from '../config/news';

const HOME = 'https://www.nseindia.com';
const API = `${HOME}/api/corporate-announcements?index=equities`;
const HEADERS = {
  'user-agent': 'Mozilla/5.0 (compatible; trading-news/1.0)',
  accept: 'application/json, text/plain, */*',
  referer: `${HOME}/companies-listing/corporate-filings-announcements`,
};
const IST_OFFSETS = { hours: 5, minutes: 30 };
const MONTHS = [
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
];

const RowSchema = z.object({
  symbol: z.string().min(1),
  desc: z.string().default(''),
  attchmntText: z.string().optional(),
  an_dt: z.string(),
  sm_name: z.string().optional(),
});
const ResponseSchema = z.array(z.unknown());

/** "18-Dec-2026 10:15:30" (IST) to an instant; undefined when malformed. */
export function parseNseTime(text: string): Date | undefined {
  const match =
    /^(\d{1,2})-([A-Za-z]{3})-(\d{4}) (\d{2}):(\d{2}):(\d{2})$/.exec(
      text.trim(),
    );
  if (!match) return undefined;
  const month = MONTHS.indexOf(match[2].toLowerCase());
  if (month < 0) return undefined;
  const utc = Date.UTC(
    Number(match[3]),
    month,
    Number(match[1]),
    Number(match[4]) - IST_OFFSETS.hours,
    Number(match[5]) - IST_OFFSETS.minutes,
    Number(match[6]),
  );
  return new Date(utc);
}

/** Rows that do not parse are skipped; the id is a hash so reruns dedupe. */
export function parseNseAnnouncements(json: unknown): Announcement[] {
  const rows = ResponseSchema.safeParse(json);
  if (!rows.success) return [];
  const announcements: Announcement[] = [];
  for (const raw of rows.data) {
    const row = RowSchema.safeParse(raw);
    if (!row.success) continue;
    const publishedAt = parseNseTime(row.data.an_dt);
    if (!publishedAt) continue;
    const { symbol, desc, attchmntText, sm_name } = row.data;
    announcements.push({
      id: createHash('sha256')
        .update(`NSE|${symbol}|${row.data.an_dt}|${desc}`)
        .digest('hex')
        .slice(0, 32),
      exchange: 'NSE',
      symbol,
      companyName: sm_name ?? symbol,
      subject: desc,
      ...(attchmntText ? { body: attchmntText } : {}),
      publishedAt,
    });
  }
  return announcements;
}

/** NSE corporate announcements. NSE needs a session cookie from the home page. */
export class NseAnnouncementSource implements AnnouncementSource {
  private cookie = '';

  async fetch(): Promise<Announcement[]> {
    if (!this.cookie) await this.refreshCookie();
    let response = await this.get();
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel();
      await this.refreshCookie();
      response = await this.get();
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`NSE returned HTTP ${response.status}`);
    }
    return parseNseAnnouncements(await response.json());
  }

  private get(): Promise<Response> {
    return this.request(API, 'announcements', {
      ...HEADERS,
      cookie: this.cookie,
    });
  }

  private async refreshCookie(): Promise<void> {
    const response = await this.request(HOME, 'session', HEADERS);
    // The home-page body is not needed, but must be released before the API call.
    await response.body?.cancel();
    if (!response.ok) {
      throw new Error(`NSE session returned HTTP ${response.status}`);
    }
    this.cookie = response.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ');
    if (!this.cookie) throw new Error('NSE session returned no cookies');
  }

  private async request(
    url: string,
    stage: 'session' | 'announcements',
    headers: Record<string, string>,
  ): Promise<Response> {
    try {
      return await fetch(url, {
        headers,
        signal: AbortSignal.timeout(newsConfig.fetchTimeoutMs),
      });
    } catch (error) {
      const reason =
        typeof error === 'object' &&
        error !== null &&
        'name' in error &&
        error.name === 'TimeoutError'
          ? `timed out after ${newsConfig.fetchTimeoutMs}ms`
          : `failed: ${error instanceof Error ? error.message : String(error)}`;
      const failure = new Error(`NSE ${stage} request ${reason}`);
      Object.defineProperty(failure, 'cause', { value: error });
      throw failure;
    }
  }
}
