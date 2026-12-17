import { deepFreeze } from './deepFreeze';

export const newsConfig = deepFreeze({
  pollIntervalMs: 150_000,
  llm: { temperature: 0, timeoutMs: 20_000, retries: 1 },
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
