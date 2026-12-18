import type { Pool } from 'pg';
import type { TradingMode } from '../types/core';
import type { NewsCategory, NewsImpact, NewsScore } from '../types/news';
import type { ScoreStore, StoredNews } from './ports';

interface ScoreRow {
  announcement_id: string;
  symbol: string;
  category: NewsCategory;
  sentiment: string;
  impact: NewsImpact;
  confidence: string;
  key_facts: string[];
  summary: string;
  published_at: Date;
  scored_at: Date;
}

export class PgScoreStore implements ScoreStore {
  constructor(
    private readonly pool: Pick<Pool, 'query'>,
    private readonly mode: TradingMode,
    private readonly now: () => Date,
  ) {}

  async knownIds(since: Date): Promise<Set<string>> {
    const result = await this.pool.query<{ id: string }>(
      'SELECT id FROM announcements WHERE published_at >= $1',
      [since],
    );
    return new Set(result.rows.map((row) => row.id));
  }

  async scoresSince(since: Date): Promise<NewsScore[]> {
    const result = await this.pool.query<ScoreRow>(
      `SELECT announcement_id, symbol, category, sentiment, impact, confidence,
              key_facts, summary, published_at, scored_at
         FROM news_scores WHERE published_at >= $1 AND mode = $2`,
      [since, this.mode],
    );
    return result.rows.map((row) => ({
      announcementId: row.announcement_id,
      symbol: row.symbol,
      category: row.category,
      sentiment: Number(row.sentiment),
      impact: row.impact,
      confidence: Number(row.confidence),
      keyFacts: row.key_facts,
      summary: row.summary,
      publishedAt: row.published_at,
      scoredAt: row.scored_at,
    }));
  }

  async save({ announcement, score, rawResponse }: StoredNews): Promise<void> {
    await this.pool.query(
      `INSERT INTO announcements
         (id, exchange, symbol, company_name, subject, body, published_at, fetched_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (id) DO NOTHING`,
      [
        announcement.id,
        announcement.exchange,
        announcement.symbol,
        announcement.companyName,
        announcement.subject,
        announcement.body ?? null,
        announcement.publishedAt,
        this.now(),
      ],
    );
    await this.pool.query(
      `INSERT INTO news_scores
         (announcement_id, mode, symbol, category, sentiment, impact, confidence,
          key_facts, summary, published_at, scored_at, raw_response)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (announcement_id) DO NOTHING`,
      [
        score.announcementId,
        this.mode,
        score.symbol,
        score.category,
        score.sentiment,
        score.impact,
        score.confidence,
        JSON.stringify(score.keyFacts),
        score.summary,
        score.publishedAt,
        score.scoredAt,
        rawResponse,
      ],
    );
  }
}
