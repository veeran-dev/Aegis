import { fetchRss, rssItems, rssTag } from '../shared/rss';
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

/** "SBIPVTBNK  : SBI Funds ..." — some descriptions start with the symbol. */
const SYMBOL_PREFIX = /^([A-Z0-9&._-]{2,20})\s+:\s+/;

/**
 * Parses the RSS. Each item: title = company name, description = text then
 * "|SUBJECT: <subject>", pubDate = "23-Dec-2026 08:27:04" (IST). Items that
 * do not parse are skipped; the id is a hash so polls and restarts dedupe.
 */
export function parseNseRss(xml: string): Announcement[] {
  const announcements: Announcement[] = [];
  for (const item of rssItems(xml)) {
    const companyName = rssTag(item, 'title');
    const description = rssTag(item, 'description');
    const pubDate = rssTag(item, 'pubDate');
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
    const xml = await fetchRss(
      this.url,
      'NSE announcements RSS',
      newsConfig.fetchTimeoutMs,
    );
    return parseNseRss(xml);
  }
}
