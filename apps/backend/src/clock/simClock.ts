import type { Cancel, Clock } from './clock';

interface Timer {
  seq: number;
  due: number;
  intervalMs?: number;
  fn: () => void;
  cancelled: boolean;
}

/**
 * Manually driven clock for replay, backtests and tests. Time only moves when
 * `advanceTo` / `advanceBy` / `set` is called; timers fire in due order.
 */
export class SimClock implements Clock {
  private current: number;
  private nextSeq = 0;
  private timers: Timer[] = [];

  constructor(start: Date) {
    this.current = start.getTime();
  }

  now(): Date {
    return new Date(this.current);
  }

  after(delayMs: number, fn: () => void): Cancel {
    return this.schedule(delayMs, undefined, fn);
  }

  every(intervalMs: number, fn: () => void): Cancel {
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
      throw new RangeError('intervalMs must be a positive number');
    }
    return this.schedule(intervalMs, intervalMs, fn);
  }

  advanceBy(ms: number): void {
    this.advanceTo(new Date(this.current + ms));
  }

  /** Moves time forward, firing every timer due on the way, in order. */
  advanceTo(target: Date): void {
    const targetMs = target.getTime();
    if (targetMs < this.current) {
      throw new RangeError('SimClock cannot move backwards');
    }
    for (;;) {
      const next = this.nextDue(targetMs);
      if (!next) break;
      this.current = next.due;
      if (next.intervalMs === undefined) {
        next.cancelled = true;
      } else {
        next.due += next.intervalMs;
        next.seq = this.nextSeq++;
      }
      next.fn();
      this.timers = this.timers.filter((timer) => !timer.cancelled);
    }
    this.current = targetMs;
  }

  private schedule(
    delayMs: number,
    intervalMs: number | undefined,
    fn: () => void,
  ): Cancel {
    if (!Number.isFinite(delayMs) || delayMs < 0) {
      throw new RangeError('delayMs must be a non-negative number');
    }
    const timer: Timer = {
      seq: this.nextSeq++,
      due: this.current + delayMs,
      intervalMs,
      fn,
      cancelled: false,
    };
    this.timers.push(timer);
    return () => {
      timer.cancelled = true;
    };
  }

  private nextDue(limit: number): Timer | undefined {
    let best: Timer | undefined;
    for (const timer of this.timers) {
      if (timer.cancelled || timer.due > limit) continue;
      if (
        !best ||
        timer.due < best.due ||
        (timer.due === best.due && timer.seq < best.seq)
      ) {
        best = timer;
      }
    }
    return best;
  }
}
