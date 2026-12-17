import { istDayStart, parseHhmm } from '../clock/ist';
import { marketConfig, type MarketConfig } from '../config/market';

const MINUTE_MS = 60_000;

export interface SessionWindow {
  open: Date;
  /** Exclusive end of continuous trading. */
  close: Date;
}

/** Trading session of the IST day containing `date`. */
export function sessionFor(
  date: Date,
  config: MarketConfig = marketConfig,
): SessionWindow {
  const dayStart = istDayStart(date).getTime();
  return {
    open: new Date(dayStart + parseHhmm(config.session.open) * MINUTE_MS),
    close: new Date(dayStart + parseHhmm(config.session.close) * MINUTE_MS),
  };
}

/**
 * Start of the `minutes`-wide bucket containing `ts`, aligned to the session
 * open (09:15 IST). Returns null before the open or from the close onwards.
 */
export function bucketStartFor(
  ts: Date,
  minutes: number,
  config: MarketConfig = marketConfig,
): Date | null {
  const { open, close } = sessionFor(ts, config);
  if (ts.getTime() < open.getTime() || ts.getTime() >= close.getTime()) {
    return null;
  }
  const width = minutes * MINUTE_MS;
  const index = Math.floor((ts.getTime() - open.getTime()) / width);
  return new Date(open.getTime() + index * width);
}
