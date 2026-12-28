import { rules, type RulesConfig } from '../config/rules';
import { directionOf } from '../shared/direction';
import { planDistances } from '../shared/planDistances';
import type { Side } from '../types/core';
import type { LevelsSnapshot, PastBreaks } from '../types/levels';

export interface DailyBar {
  open: number;
  high: number;
  low: number;
  close: number;
}

const SIDES: readonly Side[] = ['BUY', 'SELL'];

/**
 * How today's plan would have done on the stock's earlier days. A day counts
 * for a side when it traded beyond the previous day's high (or low). Daily
 * candles don't show the order of prices, so a day that touched both stop and
 * target counts as stopped. Undefined when nothing can be measured. Pure.
 */
export function pastBreaksOf(
  daily: readonly DailyBar[],
  levels: Pick<LevelsSnapshot, 'pdc' | 'atrDaily' | 'tradeDate'>,
  config: RulesConfig = rules,
): PastBreaks | undefined {
  const { pdc, atrDaily, tradeDate } = levels;
  const found = planDistances(pdc, atrDaily, tradeDate, config);
  if ('reason' in found) return undefined;
  const stop = found.stop / pdc;
  const target = found.target / pdc;

  const results: number[] = [];
  let targets = 0;
  for (let i = 1; i < daily.length; i += 1) {
    const day = daily[i];
    const before = daily[i - 1];
    for (const side of SIDES) {
      const dir = directionOf(side);
      const edge = side === 'BUY' ? before.high : before.low;
      // A day that opened past the level could only be entered from its open.
      const level = dir.beyond(day.open, edge) ? day.open : edge;
      const best = side === 'BUY' ? day.high : day.low;
      const worst = side === 'BUY' ? day.low : day.high;
      if (!dir.beyond(best, level)) continue;
      const move = (price: number) => dir.distance(price, level) / level;
      if (move(worst) <= -stop) {
        results.push(-stop);
      } else if (move(best) >= target) {
        results.push(target);
        targets += 1;
      } else {
        results.push(move(day.close));
      }
    }
  }
  if (results.length === 0) return undefined;
  const sum = results.reduce((a, b) => a + b, 0);
  return {
    breaks: results.length,
    targets,
    meanPct: (sum / results.length) * 100,
  };
}
