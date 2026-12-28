import { deepFreeze } from './deepFreeze';

export const newsConfig = deepFreeze({
  pollIntervalMs: 150_000,
  fetchTimeoutMs: 15_000,
  /**
   * Where announcements come from. 'NSE_RSS' (archive host, no cookies) is the
   * default: www.nseindia.com's API answers many connections with 403 or
   * times out. 'NSE_API' is kept for connections it does serve.
   */
  source: 'NSE_RSS' as 'NSE_RSS' | 'NSE_API',
  /** Consecutive failed polls before the feed is reported down (about 7.5 min). */
  outageAfterFailures: 3,
  llm: {
    /** Overridable with ANTHROPIC_MODEL. */
    model: 'claude-haiku-4-5',
    temperature: 0,
    timeoutMs: 20_000,
    retries: 1,
    /** A ceiling, not a target: about four times a normal answer. */
    maxTokens: 1_000,
    /** Asked for in the prompt; a longer answer is trimmed, not rejected. */
    maxKeyFacts: 5,
    maxSummaryChars: 300,
  },
  /** Polling happens only between these IST times. */
  window: { start: '08:30', end: '15:30' },
  /** Announcement text sent to the LLM is cut to this many characters. */
  maxTextChars: 4_000,
  impactWeight: { LOW: 0.3, MEDIUM: 0.6, HIGH: 1.0 },
  /** Effective score decays with this half-life. */
  halfLifeMinutes: 90,
  /** Routine filings skipped without an LLM call (case-insensitive substrings). */
  routineKeywords: [
    'trading window',
    'loss of share certificate',
    'compliance certificate',
    'newspaper publication',
    'intimation of investor meet',
  ],
});

export type NewsConfig = typeof newsConfig;
