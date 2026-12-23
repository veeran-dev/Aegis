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
  /**
   * Raised when the feed has failed `outageAfterFailures` polls in a row and
   * when it recovers: while it is down, news-based checks see no news.
   */
  alert?: (level: 'warn' | 'error', message: string) => void;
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
  private failures = 0;
  private downSince: Date | undefined;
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
      this.onFetchFailed(describe(error));
      return;
    }
    this.onFetchSucceeded();
    const oldestFirst = [...announcements].sort(
      (a, b) => a.publishedAt.getTime() - b.publishedAt.getTime(),
    );
    for (const announcement of oldestFirst) {
      await this.handle(announcement);
    }
  }

  /** Down since this time (consecutive failed polls), or undefined. */
  get outageSince(): Date | undefined {
    return this.downSince;
  }

  private onFetchFailed(reason: string): void {
    this.failures += 1;
    this.deps.logger.warn('Announcement fetch failed', {
      reason,
      consecutiveFailures: this.failures,
    });
    if (this.failures === this.config.outageAfterFailures) {
      this.downSince = this.deps.clock.now();
      const message =
        `News feed down: ${this.failures} polls failed in a row (${reason}). ` +
        'Until it recovers no news is scored, so the news filter (F) and the ' +
        'high-impact-news risk check cannot block anything.';
      this.deps.logger.error(message);
      this.deps.alert?.('error', message);
    }
  }

  private onFetchSucceeded(): void {
    if (this.downSince) {
      const message = `News feed recovered after ${this.failures} failed polls`;
      this.deps.logger.info(message, {
        downSince: this.downSince.toISOString(),
      });
      this.deps.alert?.('warn', message);
    }
    this.failures = 0;
    this.downSince = undefined;
  }

  private async handle(announcement: Announcement): Promise<void> {
    if (this.seen.has(announcement.id)) return;
    this.seen.add(announcement.id);
    const symbol = this.deps.mapper.map(
      announcement.symbol,
      announcement.companyName,
    );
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
