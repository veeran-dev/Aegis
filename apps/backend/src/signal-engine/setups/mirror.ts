import type { Bias } from '../../types/signal';
import type { Side } from '../../types/core';

interface Extremes {
  high: number;
  low: number;
}

/**
 * Direction helper so every long rule is written once and the short rule is
 * its exact mirror. "Beyond" means further in the trade's direction: above for
 * longs, below for shorts.
 */
export interface Direction {
  readonly side: Side;
  readonly bias: Exclude<Bias, 'NONE'>;
  readonly sign: 1 | -1;
  /** `a` is strictly further in the trade direction than `b`. */
  beyond(a: number, b: number): boolean;
  /** Signed distance of `a` beyond `b` (negative when `a` is behind `b`). */
  distance(a: number, b: number): number;
  /** The candle extreme in the trade direction (high for longs, low for shorts). */
  favourable(candle: Extremes): number;
  /** The candle extreme against the trade (low for longs, high for shorts). */
  adverse(candle: Extremes): number;
  /** The value furthest in the trade direction (max for longs, min for shorts). */
  best(...values: number[]): number;
  /** The value furthest against the trade direction (min for longs, max for shorts). */
  worst(...values: number[]): number;
  /** Moves `price` by `amount` in the trade direction. */
  shift(price: number, amount: number): number;
  /** Moves `price` by `amount` against the trade direction. */
  back(price: number, amount: number): number;
}

function build(side: Side): Direction {
  const sign = side === 'BUY' ? 1 : -1;
  return {
    side,
    bias: side === 'BUY' ? 'LONG' : 'SHORT',
    sign,
    beyond: (a, b) => sign * (a - b) > 0,
    distance: (a, b) => sign * (a - b),
    favourable: (c) => (sign === 1 ? c.high : c.low),
    adverse: (c) => (sign === 1 ? c.low : c.high),
    best: (...values) =>
      sign === 1 ? Math.max(...values) : Math.min(...values),
    worst: (...values) =>
      sign === 1 ? Math.min(...values) : Math.max(...values),
    shift: (price, amount) => price + sign * amount,
    back: (price, amount) => price - sign * amount,
  };
}

const LONG = build('BUY');
const SHORT = build('SELL');

export function directionOf(side: Side): Direction {
  return side === 'BUY' ? LONG : SHORT;
}

/** Mirrors an indicator that is symmetric around 50 (RSI). */
export function mirrorRsi(rsi: number, dir: Direction): number {
  return dir.sign === 1 ? rsi : 100 - rsi;
}
