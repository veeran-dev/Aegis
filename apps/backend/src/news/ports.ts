import type { Announcement, NewsScore } from '../types/news';

/** Where announcements come from (NSE API in production). */
export interface AnnouncementSource {
  fetch(): Promise<Announcement[]>;
}

export interface LlmRequest {
  system: string;
  user: string;
  /** Left out for models that no longer accept it. */
  temperature?: number;
  effort?: 'low' | 'medium' | 'high';
  /** JSON schema the answer must follow. */
  schema?: Record<string, unknown>;
  maxTokens: number;
  timeoutMs: number;
}

/** A text-in, text-out model. Providers implement this; tests use a fake. */
export interface LlmClient {
  complete(request: LlmRequest): Promise<string>;
}

export interface StoredNews {
  announcement: Announcement;
  score: NewsScore;
  rawResponse: string;
}

export interface ScoreStore {
  /** Announcement ids already processed since `since` (survives restarts). */
  knownIds(since: Date): Promise<Set<string>>;
  scoresSince(since: Date): Promise<NewsScore[]>;
  save(item: StoredNews): Promise<void>;
}

/** What the prompt says about the company; unknown fields are left out. */
export interface CompanyContext {
  marketCapCr?: number;
  annualRevenueCr?: number;
}
