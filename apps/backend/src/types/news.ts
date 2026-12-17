import type { Exchange } from './core';

export type NewsCategory =
  | 'RESULTS'
  | 'ORDER_WIN'
  | 'LEGAL'
  | 'REGULATORY'
  | 'MANAGEMENT'
  | 'CORPORATE_ACTION'
  | 'DEAL'
  | 'RATING'
  | 'OTHER';

export type NewsImpact = 'LOW' | 'MEDIUM' | 'HIGH';

export interface Announcement {
  id: string;
  exchange: Exchange;
  symbol: string;
  companyName: string;
  subject: string;
  body?: string;
  attachmentText?: string;
  publishedAt: Date;
}

export interface NewsScore {
  announcementId: string;
  symbol: string;
  category: NewsCategory;
  /** -1 (very negative) to +1 (very positive). */
  sentiment: number;
  impact: NewsImpact;
  /** 0 to 1. */
  confidence: number;
  keyFacts: string[];
  summary: string;
  publishedAt: Date;
  scoredAt: Date;
}
