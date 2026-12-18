export type DailyTrend = 'UP' | 'DOWN' | 'FLAT';
export type DayType = 'TREND_LIKELY' | 'NORMAL' | 'RANGE_LIKELY';

export interface LevelsSnapshot {
  symbol: string;
  /** IST trading date, YYYY-MM-DD. */
  tradeDate: string;
  pdh: number;
  pdl: number;
  pdc: number;
  pivot: number;
  tc: number;
  bc: number;
  cprWidthPct: number;
  r1: number;
  r2: number;
  s1: number;
  s2: number;
  /** Swing highs and lows combined, sorted. */
  dailySwings: number[];
  /** Daily pivot highs (resistance candidates for breakouts). */
  swingHighs: number[];
  /** Daily pivot lows (support candidates for breakdowns). */
  swingLows: number[];
  atrDaily: number;
  /** Previous day's 5m ATR14; the estimate used to merge levels into zones. */
  atr5: number;
  dailyEma20: number;
  dailyTrend: DailyTrend;
  dayType: DayType;
  /** Filled at 09:30 from the opening range. */
  orh?: number;
  orl?: number;
  orSize?: number;
  gapPct?: number;
  /** Merged, sorted level list. */
  zones: number[];
}
