import type { Bus } from '../bus/bus';
import type { Cancel, Clock } from '../clock/clock';
import { istDayStart, istMinutesOfDay, parseHhmm } from '../clock/ist';
import { newsConfig, type NewsConfig } from '../config/news';
import type { AppLogger } from '../logger/appLogger';
import type { Announcement } from '../types/news';
import { NewsBook } from './effectiveScore';
import type { AnnouncementSource, CompanyContext, ScoreStore } from './ports';
import { isRoutine } from './routineFilter';
import type { NewsScorer } from './scorer';
import type { SymbolMapper } from './symbolMapper';

export interface NewsServiceDeps {
  clock: Clock;
  /** Bus handle scoped to `news`. */
  bus: Bus;
  source: AnnouncementSource;
  scorer: NewsScorer;
  store: ScoreStore;
  mapper: SymbolMapper;
  book: NewsBook;
  logger: AppLogger;
  /** Optional company facts for the prompt (market cap, revenue). */
  context?: (symbol: string) => CompanyContext;
  config?: NewsConfig;
}

/**
 * Polls announcements, scores new ones for watched stocks and publishes
 * `news.scored`. Polling is serialised and never throws into the caller; the
 * trading loop only ever reads the in-memory `NewsBook`.
 */
export class NewsService {
  private readonly config: NewsConfig;
  private readonly seen = new Set<string>();
  private chain: Promise<void> = Promise.resolve();
  private cancel: Cancel | undefined;

  constructor(private readonly deps: NewsServiceDeps) {
    this.config = deps.config ?? newsConfig;
  }

  /** Restores today's scores and starts polling. */
  async start(): Promise<void> {
    const since = istDayStart(this.deps.clock.now());
    try {
      for (const id of await this.deps.store.knownIds(since)) this.seen.add(id);
      for (const score of await this.deps.store.scoresSince(since)) {
        this.deps.book.add(score);
      }
    } catch (error) {
      this.deps.logger.error('News history could not be restored', {
        reason: describe(error),
      });
    }
    this.cancel = this.deps.clock.every(this.config.pollIntervalMs, () => {
      void this.poll();
    });
    void this.poll();
  }

  stop(): void {
    this.cancel?.();
  }

  /** One polling round; resolves when it and earlier rounds are done. */
  poll(): Promise<void> {
    this.chain = this.chain.then(() => this.pollOnce());
    return this.chain;
  }

  private inWindow(): boolean {
    const minutes = istMinutesOfDay(this.deps.clock.now());
    return (
      minutes >= parseHhmm(this.config.window.start) &&
      minutes <= parseHhmm(this.config.window.end)
    );
  }

  private async pollOnce(): Promise<void> {
    if (!this.inWindow()) return;
    let announcements: Announcement[];
    try {
      announcements = await this.deps.source.fetch();
    } catch (error) {
      this.deps.logger.warn('Announcement fetch failed', {
        reason: describe(error),
      });
      return;
    }
    const oldestFirst = [...announcements].sort(
      (a, b) => a.publishedAt.getTime() - b.publishedAt.getTime(),
    );
    for (const announcement of oldestFirst) {
      await this.handle(announcement);
    }
  }

  private async handle(announcement: Announcement): Promise<void> {
    if (this.seen.has(announcement.id)) return;
    this.seen.add(announcement.id);
    const symbol = this.deps.mapper.map(announcement.symbol);
    if (!symbol || isRoutine(announcement, this.config)) return;
    try {
      const { score, rawResponse } = await this.deps.scorer.score(
        announcement,
        symbol,
        this.deps.context?.(symbol),
      );
      this.deps.book.add(score);
      try {
        await this.deps.store.save({ announcement, score, rawResponse });
      } catch (error) {
        this.deps.logger.error('News score could not be stored', {
          announcementId: announcement.id,
          reason: describe(error),
        });
      }
      this.deps.bus.emit('news.scored', score);
    } catch (error) {
      this.deps.logger.error('News handling failed', {
        announcementId: announcement.id,
        reason: describe(error),
      });
    }
  }
}

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
