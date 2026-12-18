import { newsConfig, type NewsConfig } from '../config/news';
import type { Announcement } from '../types/news';

/** True for routine filings that are skipped without an LLM call. */
export function isRoutine(
  announcement: Pick<Announcement, 'subject'>,
  config: NewsConfig = newsConfig,
): boolean {
  const subject = announcement.subject.toLowerCase();
  return config.routineKeywords.some((keyword) =>
    subject.includes(keyword.toLowerCase()),
  );
}
