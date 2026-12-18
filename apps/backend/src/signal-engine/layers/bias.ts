import type { Bias } from '../../types/signal';

export interface BiasInput {
  /** Latest 15m close, used as the price. */
  price: number;
  /** Previous trading day's close and the daily EMA20. */
  dailyClose: number;
  dailyEma20: number;
  pdh: number;
  pdl: number;
  tc: number;
  bc: number;
  m15: { close: number; ema9: number; ema20: number; vwap: number };
}

/**
 * Layer 2: stock bias, evaluated on each 15m close. Daily context, 15m trend
 * and the position versus the CPR must agree; otherwise NONE.
 */
export function stockBias(s: BiasInput): Bias {
  const dailyUp = s.dailyClose > s.dailyEma20 || s.price > s.pdh;
  const dailyDown = s.dailyClose < s.dailyEma20 || s.price < s.pdl;

  const m15Up = s.m15.ema9 > s.m15.ema20 && s.m15.close > s.m15.vwap;
  const m15Down = s.m15.ema9 < s.m15.ema20 && s.m15.close < s.m15.vwap;

  const aboveCpr = s.price > Math.max(s.tc, s.bc);
  const belowCpr = s.price < Math.min(s.tc, s.bc);

  if (dailyUp && m15Up && aboveCpr) return 'LONG';
  if (dailyDown && m15Down && belowCpr) return 'SHORT';
  return 'NONE';
}
