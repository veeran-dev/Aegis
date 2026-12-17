import type { Cancel, Clock } from './clock';

export class RealClock implements Clock {
  now(): Date {
    return new Date();
  }

  after(delayMs: number, fn: () => void): Cancel {
    const timer = setTimeout(fn, delayMs);
    return () => clearTimeout(timer);
  }

  every(intervalMs: number, fn: () => void): Cancel {
    const timer = setInterval(fn, intervalMs);
    return () => clearInterval(timer);
  }
}
