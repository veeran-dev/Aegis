export type Cancel = () => void;

/**
 * Time source for all logic. Business code never calls `Date.now()` or
 * `new Date()` directly so replay and tests stay deterministic.
 */
export interface Clock {
  now(): Date;
  /** Run `fn` once after `delayMs`. */
  after(delayMs: number, fn: () => void): Cancel;
  /** Run `fn` every `intervalMs` until cancelled. */
  every(intervalMs: number, fn: () => void): Cancel;
}
