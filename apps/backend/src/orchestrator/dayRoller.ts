import type { Clock } from '../clock/clock';
import { istDate } from '../clock/ist';

export interface DaySystem {
  readonly running: boolean;
  startDay(): Promise<void>;
  endDay(): Promise<void>;
}

export interface DayRollerDeps {
  clock: Clock;
  system: DaySystem;
  onStarted?: (tradeDate: string) => void;
  onFailed?: (tradeDate: string, error: unknown) => void;
}

/**
 * Starts the trading day when the feed connects, once per IST date. A
 * long-running process therefore starts day 2 when the feed connects on day
 * 2 (after the morning Kite login), instead of staying idle until restarted.
 * If yesterday never wound down (e.g. the process slept through the close),
 * it is ended first so the new day starts from a clean state.
 */
export class DayRoller {
  private startedFor?: string;
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly deps: DayRollerDeps) {}

  /** Call on every "connected" feed status; extra calls on the same day are no-ops. */
  onConnected(): Promise<void> {
    const today = istDate(this.deps.clock.now());
    if (this.startedFor === today) return this.chain;
    this.startedFor = today;
    this.chain = this.chain.then(() => this.roll(today));
    return this.chain;
  }

  get tradeDate(): string | undefined {
    return this.startedFor;
  }

  private async roll(today: string): Promise<void> {
    try {
      if (this.deps.system.running) await this.deps.system.endDay();
      await this.deps.system.startDay();
      this.deps.onStarted?.(today);
    } catch (error) {
      // Allow the next "connected" status to try again today.
      if (this.startedFor === today) this.startedFor = undefined;
      this.deps.onFailed?.(today, error);
    }
  }
}
