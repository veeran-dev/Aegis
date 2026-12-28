import type { Clock } from '../clock/clock';
import { istDate } from '../clock/ist';
import { picksConfig } from '../config/picks';
import {
  DalalosLimitError,
  type DalalosLimit,
} from '../fundamental-analysis/dalalos.client';
import { scoreFundamentals } from '../fundamental-analysis/fundamental-score';
import type { DalalEnvelope } from '../fundamental-analysis/fundamental.types';
import { addDays } from '../swing/calendar';
import type { Fundamentals } from './types';

/** The two DalalOS answers the score needs. */
export interface FundamentalsProvider {
  financials(symbol: string): Promise<DalalEnvelope>;
  shareholding(symbol: string): Promise<DalalEnvelope>;
}

export interface FundamentalsDeps {
  clock: Clock;
  provider: FundamentalsProvider;
  /** Newest fundamentals saved with an earlier pick, on or after that date. */
  saved(symbol: string, since: string): Promise<Fundamentals | undefined>;
  sleep(ms: number): Promise<void>;
  progress?: (text: string) => void;
  config?: typeof picksConfig.fundamentals;
}

export const MISSING_NOTES: Record<
  NonNullable<Fundamentals['missing']>,
  string
> = {
  RATE_LIMITED: 'Not fetched: DalalOS rate limit reached.',
  CREDITS_USED: 'Not fetched: the monthly DalalOS credits are used up.',
  FAILED: 'Not available from DalalOS.',
};

export function missingFundamentals(
  missing: NonNullable<Fundamentals['missing']>,
): Fundamentals {
  return { score: null, note: MISSING_NOTES[missing], facts: [], missing };
}

/**
 * Fundamentals for the evening list. Company results change once a quarter, so
 * a recent saved answer is used first. New ones are asked for one call at a
 * time, inside DalalOS's limit per minute.
 */
export class PicksFundamentals {
  private readonly cfg: typeof picksConfig.fundamentals;
  private lastCall = -Infinity;
  private retriesLeft: number;
  /** Set once DalalOS keeps refusing: the other stocks are not asked for. */
  private refused?: DalalosLimit;

  constructor(private readonly deps: FundamentalsDeps) {
    this.cfg = deps.config ?? picksConfig.fundamentals;
    this.retriesLeft = this.cfg.retries;
  }

  async get(symbol: string): Promise<Fundamentals> {
    const today = istDate(this.deps.clock.now());
    const saved = await this.deps.saved(
      symbol,
      addDays(today, -this.cfg.fallbackDays),
    );
    if (saved?.asOf && saved.asOf >= addDays(today, -this.cfg.reuseDays)) {
      return saved;
    }
    try {
      const financials = await this.call(() =>
        this.deps.provider.financials(symbol),
      );
      const shareholding = await this.call(() =>
        this.deps.provider.shareholding(symbol),
      );
      const score = scoreFundamentals(financials, shareholding);
      return {
        score: score.value,
        note: score.unavailableReason,
        facts: score.rules.map(({ name, value, passed }) => ({
          name,
          value,
          passed,
        })),
        asOf: today,
      };
    } catch (error) {
      if (saved) return saved;
      return missingFundamentals(
        error instanceof DalalosLimitError ? error.limit : 'FAILED',
      );
    }
  }

  private async call(ask: () => Promise<DalalEnvelope>) {
    for (;;) {
      if (this.refused) throw new DalalosLimitError(this.refused);
      const { clock, sleep } = this.deps;
      const wait = this.lastCall + this.cfg.gapMs - clock.now().getTime();
      if (wait > 0) await sleep(wait);
      this.lastCall = clock.now().getTime();
      try {
        return await ask();
      } catch (error) {
        if (!(error instanceof DalalosLimitError)) throw error;
        if (error.limit === 'CREDITS_USED' || this.retriesLeft === 0) {
          this.refused = error.limit;
          throw error;
        }
        this.retriesLeft -= 1;
        this.deps.progress?.(
          `DalalOS rate limit reached. Waiting ${
            this.cfg.retryWaitMs / 1000
          } seconds...`,
        );
        await sleep(this.cfg.retryWaitMs);
      }
    }
  }
}
