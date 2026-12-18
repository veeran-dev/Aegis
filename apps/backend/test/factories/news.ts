import type { Announcement, NewsScore } from '../../src/types/news';

export const announcement = (
  overrides: Partial<Announcement> = {},
): Announcement => ({
  id: 'ann-1',
  exchange: 'NSE',
  symbol: 'TCS',
  companyName: 'Tata Consultancy Services',
  subject: 'Award of order',
  body: 'TCS has won a contract worth Rs 2,000 crore.',
  publishedAt: new Date('2026-12-17T04:45:00.000Z'),
  ...overrides,
});

export const newsScore = (overrides: Partial<NewsScore> = {}): NewsScore => ({
  announcementId: 'ann-1',
  symbol: 'NSE:TCS',
  category: 'ORDER_WIN',
  sentiment: 0.8,
  impact: 'HIGH',
  confidence: 0.9,
  keyFacts: [],
  summary: 'Large order',
  publishedAt: new Date('2026-12-17T04:45:00.000Z'),
  scoredAt: new Date('2026-12-17T04:46:00.000Z'),
  ...overrides,
});

export const llmJson = (overrides: Record<string, unknown> = {}): string =>
  JSON.stringify({
    category: 'ORDER_WIN',
    sentiment: 0.7,
    impact: 'HIGH',
    confidence: 0.85,
    key_facts: ['Rs 2,000 crore order'],
    summary: 'TCS won a large contract.',
    ...overrides,
  });
