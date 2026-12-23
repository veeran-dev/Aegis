import { createHash } from 'node:crypto';
import { newsConfig } from '../config/news';
import type { Announcement } from '../types/news';
import { parseNseTime } from './nseSource';
import type { AnnouncementSource } from './ports';

/**
 * NSE's announcements RSS on its archive host. Unlike the www.nseindia.com
 * API it needs no session cookies and is not behind the bot check that
 * answers some connections with 403 or lets them time out.
 */
export const NSE_ANNOUNCEMENTS_RSS =
  'https://nsearchives.nseindia.com/content/RSS/Online_announcements.xml';

const HEADERS = {
  'user-agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) Chrome/131.0 Safari/537.36',
  accept: 'application/rss+xml, application/xml;q=0.9, */*;q=0.8',
};

/** "SBIPVTBNK  : SBI Funds ..." — some descriptions start with the symbol. */
const SYMBOL_PREFIX = /^([A-Z0-9&._-]{2,20})\s+:\s+/;

function decodeXml(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) =>
      String.fromCodePoint(parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .trim();
}

function tag(item: string, name: string): string {
  const match = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(item);
  return match ? decodeXml(match[1]) : '';
}

/**
 * Parses the RSS. Each item: title = company name, description = text then
 * "|SUBJECT: <subject>", pubDate = "23-Dec-2026 08:27:04" (IST). Items that
 * do not parse are skipped; the id is a hash so polls and restarts dedupe.
 */
export function parseNseRss(xml: string): Announcement[] {
  const announcements: Announcement[] = [];
  for (const match of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const item = match[1];
    const companyName = tag(item, 'title');
    const description = tag(item, 'description');
    const pubDate = tag(item, 'pubDate');
    const publishedAt = parseNseTime(pubDate);
    if (!companyName || !publishedAt) continue;

    const split = description.lastIndexOf('|SUBJECT:');
    const text = (
      split >= 0 ? description.slice(0, split) : description
    ).trim();
    const subject =
      split >= 0 ? description.slice(split + '|SUBJECT:'.length).trim() : '';
    const prefix = SYMBOL_PREFIX.exec(text);
    const body = (prefix ? text.slice(prefix[0].length) : text).trim();

    announcements.push({
      id: createHash('sha256')
        .update(`NSE|${companyName}|${pubDate}|${description}`)
        .digest('hex')
        .slice(0, 32),
      exchange: 'NSE',
      // Often unknown here: the mapper then matches the company name.
      symbol: prefix?.[1] ?? '',
      companyName,
      subject: subject || body.slice(0, 200),
      ...(body ? { body } : {}),
      publishedAt,
    });
  }
  return announcements;
}

export class NseRssAnnouncementSource implements AnnouncementSource {
  constructor(private readonly url: string = NSE_ANNOUNCEMENTS_RSS) {}

  async fetch(): Promise<Announcement[]> {
    let response: Response;
    try {
      response = await fetch(this.url, {
        headers: HEADERS,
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
      const failure = new Error(`NSE announcements RSS ${reason}`);
      Object.defineProperty(failure, 'cause', { value: error });
      throw failure;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`NSE announcements RSS returned HTTP ${response.status}`);
    }
    const xml = await response.text();
    if (!xml.includes('<rss')) {
      throw new Error(
        'NSE announcements RSS returned something other than RSS',
      );
    }
    return parseNseRss(xml);
  }
}
