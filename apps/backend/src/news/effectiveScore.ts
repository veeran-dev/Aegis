import { newsConfig, type NewsConfig } from '../config/news';
import type { NewsScoreProvider } from '../signal-engine/ports';
import type { NewsScore } from '../types/news';

const MINUTE_MS = 60_000;

/** Sum of sentiment x impact weight x confidence x half-life decay, clamped to [-1, 1]. */
export function effectiveNewsScore(
  scores: readonly NewsScore[],
  now: Date,
  config: NewsConfig = newsConfig,
): number {
  let total = 0;
  for (const score of scores) {
    const ageMinutes = Math.max(
      0,
      (now.getTime() - score.publishedAt.getTime()) / MINUTE_MS,
    );
    const decay = Math.pow(0.5, ageMinutes / config.halfLifeMinutes);
    total +=
      score.sentiment *
      config.impactWeight[score.impact] *
      score.confidence *
      decay;
  }
  return Math.max(-1, Math.min(1, total));
}

/** In-memory scores per symbol; the signal engine's read API. */
export class NewsBook implements NewsScoreProvider {
  private readonly scores = new Map<string, NewsScore[]>();

  constructor(private readonly config: NewsConfig = newsConfig) {}

  add(score: NewsScore): void {
    const list = this.scores.get(score.symbol) ?? [];
    list.push(score);
    this.scores.set(score.symbol, list);
  }

  effectiveScore(symbol: string, at: Date): number {
    return effectiveNewsScore(this.scores.get(symbol) ?? [], at, this.config);
  }
}
