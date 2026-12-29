import type { Cancel, Clock } from '../clock/clock';
import { istDate, istMinutesOfDay, parseHhmm } from '../clock/ist';

export interface DaySystem {
  readonly running: boolean;
  startDay(): Promise<void>;
  endDay(): Promise<void>;
}

export interface DayRollerDeps {
  clock: Clock;
  system: DaySystem;
  /** "HH:MM" IST: a feed connected earlier starts the day at this time. */
  startFrom: string;
  /** "HH:MM" IST: from here on no trading day starts. */
  close: string;
  isConnected: () => boolean;
  onSkipped?: (reason: string) => void;
  onStarted?: (tradeDate: string) => void;
  onFailed?: (tradeDate: string, error: unknown) => void;
}

/**
 * Starts the trading day when the feed connects, once per IST date. A
 * long-running process therefore starts day 2 when the feed connects on day
 * 2 (after the morning Kite login), instead of staying idle until restarted.
 * If yesterday never wound down (e.g. the process slept through the close),
 * it is ended first so the new day starts from a clean state.
 *
 * A login after the close, or a reconnect during the night, starts nothing:
 * the scanner would save picks from the wrong hour as that day's picks.
 */
export class DayRoller {
  private startedFor?: string;
  private skippedOn?: string;
  private cancelEarly?: Cancel;
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly deps: DayRollerDeps) {}

  /** Call on every "connected" feed status; extra calls on the same day are no-ops. */
  onConnected(): Promise<void> {
    const now = this.deps.clock.now();
    const today = istDate(now);
    if (this.startedFor === today) return this.chain;
    const minutes = istMinutesOfDay(now);
    if (minutes >= parseHhmm(this.deps.close)) {
      if (this.skippedOn !== today) {
        this.deps.onSkipped?.(
          `The market closed at ${this.deps.close}; no trading day is started.`,
        );
      }
      this.skippedOn = today;
      return this.chain;
    }
    const early = parseHhmm(this.deps.startFrom) - minutes;
    if (early > 0) {
      this.cancelEarly?.();
      this.cancelEarly = this.deps.clock.after(
        Math.ceil(early * 60_000),
        () => {
          if (this.deps.isConnected()) void this.onConnected();
        },
      );
      return this.chain;
    }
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
