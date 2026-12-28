import { newsConfig, type NewsConfig } from '../config/news';
import type { Clock } from '../clock/clock';
import type { AppLogger } from '../logger/appLogger';
import type { Announcement, NewsScore } from '../types/news';
import type { CompanyContext, LlmClient } from './ports';
import { buildUserPrompt, SYSTEM_PROMPT } from './promptBuilder';
import { LLM_NEWS_JSON_SCHEMA, parseLlmNews } from './schema';

export interface ScoredAnnouncement {
  score: NewsScore;
  rawResponse: string;
}

/**
 * Scores one announcement with the LLM. It never throws: any failure (network,
 * timeout, invalid JSON after the retry) yields a neutral score with
 * confidence 0, so a model outage cannot disturb the trading loop.
 */
export class NewsScorer {
  constructor(
    private readonly client: LlmClient,
    private readonly clock: Clock,
    private readonly logger: AppLogger,
    private readonly config: NewsConfig = newsConfig,
  ) {}

  async score(
    announcement: Announcement,
    symbol: string,
    context: CompanyContext = {},
  ): Promise<ScoredAnnouncement> {
    const user = buildUserPrompt(announcement, context, this.config);
    let lastRaw = '';
    let correction = '';
    for (let attempt = 0; attempt <= this.config.llm.retries; attempt += 1) {
      try {
        lastRaw = await this.client.complete({
          system: SYSTEM_PROMPT,
          user: user + correction,
          schema: LLM_NEWS_JSON_SCHEMA,
          temperature: this.config.llm.temperature,
          maxTokens: this.config.llm.maxTokens,
          timeoutMs: this.config.llm.timeoutMs,
        });
        const parsed = parseLlmNews(lastRaw, this.config.llm);
        if (parsed.ok) {
          const { news } = parsed;
          return {
            rawResponse: lastRaw,
            score: {
              announcementId: announcement.id,
              symbol,
              category: news.category,
              sentiment: news.sentiment,
              impact: news.impact,
              confidence: news.confidence,
              keyFacts: news.key_facts,
              summary: news.summary,
              publishedAt: announcement.publishedAt,
              scoredAt: this.clock.now(),
            },
          };
        }
        this.logger.warn('LLM returned an invalid news score', {
          announcementId: announcement.id,
          attempt,
          reason: parsed.reason,
        });
        // At temperature 0 the same request would get the same answer again.
        correction = `\n\nYour previous answer was rejected (${parsed.reason}). Return a corrected JSON object.`;
      } catch (error) {
        this.logger.warn('LLM call failed', {
          announcementId: announcement.id,
          attempt,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return { rawResponse: lastRaw, score: this.neutral(announcement, symbol) };
  }

  private neutral(announcement: Announcement, symbol: string): NewsScore {
    return {
      announcementId: announcement.id,
      symbol,
      category: 'OTHER',
      sentiment: 0,
      impact: 'LOW',
      confidence: 0,
      keyFacts: [],
      summary: 'Not scored (model unavailable or invalid output)',
      publishedAt: announcement.publishedAt,
      scoredAt: this.clock.now(),
    };
  }
}
