import type {
  HistoricalSource,
  HistoryBarSource,
  HistoryInterval,
  MinuteBar,
} from '../market-data/backfill';
import type { KiteTickEvent } from '../market-data/kiteTickerAdapter';
import type { Candle, DailyCandle } from '../types/candle';

/** Everything one simulated day needs, loaded read-only from the database. */
export interface SimDayData {
  /** IST trade date, YYYY-MM-DD. */
  date: string;
  /** Instruments streamed: the selected stocks and the regime index. */
  instruments: string[];
  /** Recorded ticks of `date`, ordered by exchange time. */
  ticks: KiteTickEvent[];
  /** Daily candles before `date`. */
  daily: DailyCandle[];
  /** 5m/15m candles of the days before `date` (indicator and levels seed). */
  intraday: Candle[];
}

const istMidnight = (tradeDate: string): Date =>
  new Date(`${tradeDate}T00:00:00.000+05:30`);

const toBar = (c: {
  start: Date;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}): MinuteBar => ({
  start: c.start,
  open: c.open,
  high: c.high,
  low: c.low,
  close: c.close,
  volume: c.volume,
});

/**
 * Serves the HistoryLoader and the candle repairer from preloaded data, so a
 * simulation never calls Kite. Minute bars are not stored: repairs find none.
 */
export class PreloadedHistorySource
  implements HistoryBarSource, HistoricalSource
{
  constructor(private readonly data: Pick<SimDayData, 'daily' | 'intraday'>) {}

  async bars(
    symbol: string,
    interval: HistoryInterval,
    from: Date,
    to: Date,
  ): Promise<MinuteBar[]> {
    const inRange = (start: Date) => start >= from && start < to;
    if (interval === 'day') {
      return this.data.daily
        .filter((d) => d.symbol === symbol)
        .map((d) => toBar({ ...d, start: istMidnight(d.tradeDate) }))
        .filter((bar) => inRange(bar.start))
        .sort((a, b) => a.start.getTime() - b.start.getTime());
    }
    if (interval === 'minute') return [];
    const timeframe = interval === '5minute' ? '5m' : '15m';
    return this.data.intraday
      .filter(
        (c) =>
          c.symbol === symbol && c.timeframe === timeframe && inRange(c.start),
      )
      .map(toBar)
      .sort((a, b) => a.start.getTime() - b.start.getTime());
  }

  async minuteBars(): Promise<MinuteBar[]> {
    return [];
  }
}
