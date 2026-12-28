import { istDate } from '../clock/ist';
import type { IndicatorSnapshot } from '../types/indicators';
import type {
  IndicatorHistory,
  NewsScoreProvider,
  TickSizeProvider,
} from './ports';

/**
 * Assembles what the rules need from the read APIs (indicator history, news
 * score, tick size). Rules themselves never call these.
 */
export class ContextBuilder {
  constructor(
    private readonly history: IndicatorHistory,
    private readonly news: NewsScoreProvider,
    private readonly tickSizes: TickSizeProvider,
    /** How many snapshots to request; one full session of 5m candles. */
    private readonly historySize: number,
  ) {}

  /**
   * Today's closed 5m snapshots of `symbol` up to and including `snapshot`,
   * oldest first. Yesterday's seed candles are excluded.
   */
  windowFor(symbol: string, snapshot: IndicatorSnapshot): IndicatorSnapshot[] {
    const today = istDate(snapshot.ts);
    const window = this.history
      .getHistory(symbol, '5m', this.historySize)
      .filter(
        (s) =>
          istDate(s.ts) === today && s.ts.getTime() <= snapshot.ts.getTime(),
      );
    const last = window[window.length - 1];
    if (last && last.ts.getTime() === snapshot.ts.getTime()) {
      return [...window.slice(0, -1), snapshot];
    }
    return [...window, snapshot];
  }

  /** Today's closed 15m snapshots of `symbol` up to `at`, oldest first. */
  longerWindowFor(symbol: string, at: Date): IndicatorSnapshot[] {
    const today = istDate(at);
    return this.history
      .getHistory(symbol, '15m', this.historySize)
      .filter((s) => istDate(s.ts) === today && s.ts.getTime() <= at.getTime());
  }

  newsScore(symbol: string, at: Date): number {
    return this.news.effectiveScore(symbol, at);
  }

  tickSize(symbol: string): number {
    return this.tickSizes.tickSize(symbol);
  }
}
