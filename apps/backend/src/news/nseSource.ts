import { z } from 'zod';
import type { Announcement } from '../types/news';
import type { AnnouncementSource } from './ports';
import { createHash } from 'node:crypto';
import { newsConfig } from '../config/news';

const HOME = 'https://www.nseindia.com';
const API = `${HOME}/api/corporate-announcements?index=equities`;
/**
 * NSE's bot protection tends to stall (not reject) requests that do not look
 * like a browser, which shows up as timeouts. Send ordinary browser headers.
 */
const HEADERS = {
  'user-agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  accept: 'application/json, text/plain, */*',
  'accept-language': 'en-US,en;q=0.9',
  referer: `${HOME}/companies-listing/corporate-filings-announcements`,
};
/** NSE session cookies are short-lived; start a new session after this. */
const SESSION_MAX_AGE_MS = 4 * 60_000;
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

/**
 * NSE corporate announcements. NSE needs session cookies from a page visit;
 * they expire within minutes and responses may rotate them. The cookie jar is
 * updated from every response, the session is renewed when it gets old, and
 * it is dropped after ANY failure so a stale cookie is never reused forever
 * (which turned one timeout into a timeout on every later poll).
 */
export class NseAnnouncementSource implements AnnouncementSource {
  private jar = new Map<string, string>();
  private sessionAt = 0;

  constructor(private readonly now: () => number = () => performance.now()) {}

  async fetch(): Promise<Announcement[]> {
    try {
      if (!this.hasFreshSession()) await this.refreshCookie();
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
    } catch (error) {
      this.resetSession();
      throw error;
    }
  }

  private hasFreshSession(): boolean {
    return (
      this.jar.size > 0 && this.now() - this.sessionAt < SESSION_MAX_AGE_MS
    );
  }

  private resetSession(): void {
    this.jar.clear();
    this.sessionAt = 0;
  }

  private async get(): Promise<Response> {
    const response = await this.request(API, 'announcements', {
      ...HEADERS,
      cookie: this.cookieHeader(),
    });
    this.absorbCookies(response);
    return response;
  }

  private async refreshCookie(): Promise<void> {
    this.resetSession();
    const response = await this.request(HOME, 'session', HEADERS);
    // The home-page body is not needed, but must be released before the API call.
    await response.body?.cancel();
    if (!response.ok) {
      throw new Error(`NSE session returned HTTP ${response.status}`);
    }
    this.absorbCookies(response);
    if (this.jar.size === 0) throw new Error('NSE session returned no cookies');
    this.sessionAt = this.now();
  }

  private absorbCookies(response: Response): void {
    for (const header of response.headers.getSetCookie()) {
      const pair = header.split(';')[0];
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      this.jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
  }

  private cookieHeader(): string {
    return [...this.jar].map(([name, value]) => `${name}=${value}`).join('; ');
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
