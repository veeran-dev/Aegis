import type { Clock } from '../clock/clock';

/**
 * Spaces calls so that at most `maxPerSecond` start per second (Kite limits
 * historical-data requests). Waiting uses the injected Clock timer unless a
 * custom `sleep` is supplied.
 */
export class RateLimiter {
  private readonly sleep: (ms: number) => Promise<void>;
  private last = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly clock: Clock,
    private readonly maxPerSecond: number,
    sleep?: (ms: number) => Promise<void>,
  ) {
    if (!(maxPerSecond > 0)) {
      throw new RangeError('maxPerSecond must be positive');
    }
    this.sleep =
      sleep ??
      ((ms) =>
        new Promise<void>((resolve) => {
          clock.after(ms, resolve);
        }));
  }

  async acquire(): Promise<void> {
    const wait =
      this.last + 1000 / this.maxPerSecond - this.clock.now().getTime();
    if (wait > 0) await this.sleep(wait);
    this.last = this.clock.now().getTime();
  }
}
