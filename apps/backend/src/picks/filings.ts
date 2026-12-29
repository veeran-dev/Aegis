import { istDate } from '../clock/ist';
import { picksConfig } from '../config/picks';
import { parseNseAnnouncements } from '../news/nseSource';
import { NSE_RSS_HEADERS } from '../shared/rss';
import type { Announcement } from '../types/news';

/** 2026-12-29 as NSE's API wants it: 29-12-2026. */
const nseDate = (date: Date) => istDate(date).split('-').reverse().join('-');

/**
 * All filings since `since`, from NSE's dated list. The RSS feed of the live
 * news holds the current day only: in the morning, last evening's filings are
 * no longer in it.
 */
export async function fetchFilings(
  since: Date,
  now: Date,
  get: typeof fetch = fetch,
  cfg = picksConfig.news,
): Promise<Announcement[]> {
  const url = new URL(cfg.filingsUrl);
  url.searchParams.set('from_date', nseDate(since));
  url.searchParams.set('to_date', nseDate(now));
  const response = await get(url, {
    headers: { ...NSE_RSS_HEADERS, accept: 'application/json' },
    signal: AbortSignal.timeout(cfg.timeoutMs),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`NSE filings returned HTTP ${response.status}`);
  }
  const filings = parseNseAnnouncements(await response.json());
  // Even a holiday weekend has some, so an empty list is a broken answer.
  if (filings.length === 0) throw new Error('NSE filings: empty list');
  return filings;
}
