import type { Clock } from '../clock/clock';
import { istDayStart } from '../clock/ist';
import { pickTradesConfig } from '../config/pickTrades';
import type { AppLogger } from '../logger/appLogger';
import type { ScoreStore } from '../news/ports';
import { isRoutine } from '../news/routineFilter';
import type { NewsScorer } from '../news/scorer';
import type { NewsGap } from '../pick-trades/types';
import { describeError } from '../shared/describeError';
import type { Announcement, NewsScore } from '../types/news';

export interface MissedNewsDeps {
  clock: Clock;
  store: ScoreStore;
  scorer: Pick<NewsScorer, 'score'>;
  /** Filings of all companies between two times, from NSE's dated list. */
  filings: (since: Date, now: Date) => Promise<Announcement[]>;
  deliver: (score: NewsScore) => void;
  logger: AppLogger;
  config?: Pick<
    typeof pickTradesConfig,
    'missedNewsAttempts' | 'missedNewsRetryMs'
  >;
}

/**
 * Delivers the news of the daily picks from the time nobody watched: evenings,
 * weekends and while Aegis was closed. The live news reads the current day
 * only, so filings of earlier days are fetched and scored here. Returns a line
 * for the screen when that failed. Never throws.
 */
export async function readMissedNews(
  gaps: readonly NewsGap[],
  deps: MissedNewsDeps,
): Promise<string | undefined> {
  if (gaps.length === 0) return undefined;
  const { clock, store, logger } = deps;
  const cfg = deps.config ?? pickTradesConfig;
  const since = new Date(Math.min(...gaps.map((g) => g.since.getTime())));
  const today = istDayStart(clock.now());
  const missed = (instrument: string, at: Date) =>
    gaps.some((g) => g.instrument === instrument && at >= g.since);
  const keyOf = (instrument: string, at: Date) =>
    `${instrument}|${at.getTime()}`;

  const scored = new Set<string>();
  try {
    for (const score of await store.scoresSince(since)) {
      if (!missed(score.symbol, score.publishedAt)) continue;
      scored.add(keyOf(score.symbol, score.publishedAt));
      deps.deliver(score);
    }
  } catch (error) {
    logger.error('Saved news of the daily picks could not be read', {
      reason: describeError(error),
    });
  }
  if (since >= today) return undefined;

  for (let attempt = 1; ; attempt += 1) {
    try {
      const filings = await deps.filings(since, clock.now());
      for (const filing of filings) {
        const instrument = `NSE:${filing.symbol}`;
        if (
          filing.publishedAt >= today ||
          !missed(instrument, filing.publishedAt) ||
          scored.has(keyOf(instrument, filing.publishedAt)) ||
          isRoutine(filing)
        ) {
          continue;
        }
        const { score, rawResponse } = await deps.scorer.score(
          filing,
          instrument,
        );
        deps.deliver(score);
        try {
          await store.save({ announcement: filing, score, rawResponse });
        } catch (error) {
          logger.error('News score could not be stored', {
            announcementId: filing.id,
            reason: describeError(error),
          });
        }
      }
      return undefined;
    } catch (error) {
      logger.warn('Filings since the last session could not be read', {
        attempt,
        reason: describeError(error),
      });
      if (attempt >= cfg.missedNewsAttempts) {
        return 'Filings since the last session could not be read, so news from that time is missing.';
      }
      await new Promise<void>((resolve) => {
        clock.after(cfg.missedNewsRetryMs, resolve);
      });
    }
  }
}
