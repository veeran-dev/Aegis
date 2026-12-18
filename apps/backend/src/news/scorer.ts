import { newsConfig, type NewsConfig } from '../config/news';
import type { Clock } from '../clock/clock';
import type { AppLogger } from '../logger/appLogger';
import type { Announcement, NewsScore } from '../types/news';
import type { CompanyContext, LlmClient } from './ports';
import { buildUserPrompt, SYSTEM_PROMPT } from './promptBuilder';
import { parseLlmNews } from './schema';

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
    for (let attempt = 0; attempt <= this.config.llm.retries; attempt += 1) {
      try {
        lastRaw = await this.client.complete({
          system: SYSTEM_PROMPT,
          user,
          temperature: this.config.llm.temperature,
          maxTokens: this.config.llm.maxTokens,
          timeoutMs: this.config.llm.timeoutMs,
        });
        const parsed = parseLlmNews(lastRaw);
        if (parsed) {
          return {
            rawResponse: lastRaw,
            score: {
              announcementId: announcement.id,
              symbol,
              category: parsed.category,
              sentiment: parsed.sentiment,
              impact: parsed.impact,
              confidence: parsed.confidence,
              keyFacts: parsed.key_facts,
              summary: parsed.summary,
              publishedAt: announcement.publishedAt,
              scoredAt: this.clock.now(),
            },
          };
        }
        this.logger.warn('LLM returned an invalid news score', {
          announcementId: announcement.id,
          attempt,
        });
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
