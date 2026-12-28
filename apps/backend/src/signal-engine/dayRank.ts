import { rules, type RulesConfig } from '../config/rules';
import type { IndicatorSnapshot } from '../types/indicators';

export interface DayRankInput {
  symbol: string;
  /** Today's closed 5m snapshots, oldest first. */
  window: readonly IndicatorSnapshot[];
  /** Usual daily move (daily ATR) and the previous close it is measured on. */
  atrDaily: number;
  previousClose: number;
}

export interface DayRank {
  symbol: string;
  score: number;
  /** Volume so far / usual volume by now; undefined without a baseline. */
  volumeRatio?: number;
  /** Usual daily move, percent of the previous close. */
  dailyMovePct: number;
}

/** Volume so far today / the usual volume of the same candles. */
export function volumeSoFar(
  window: readonly IndicatorSnapshot[],
): number | undefined {
  let actual = 0;
  let usual = 0;
  for (const s of window) {
    const ratio = s.volRatioTod ?? Number.NaN;
    if (!(ratio > 0) || !Number.isFinite(ratio)) continue;
    actual += s.volume;
    usual += s.volume / ratio;
  }
  return usual > 0 ? actual / usual : undefined;
}

/** 1 for the highest value, 0 for the lowest; equal values share a position. */
function positions(values: readonly number[]): number[] {
  if (values.length < 2) return values.map(() => 1);
  return values.map(
    (v) => 1 - values.filter((other) => other > v).length / (values.length - 1),
  );
}

/**
 * Ranks the watched stocks at one moment, best first, from volume so far and
 * the usual daily move. Volume only helps: normal, low or unknown volume all
 * count as normal, so a steady stock with a good daily move can still rank
 * high. Ties break by symbol, so replays are deterministic.
 */
export function rankStocks(
  stocks: readonly DayRankInput[],
  config: RulesConfig = rules,
): DayRank[] {
  const measured = stocks.map((s) => {
    const volumeRatio = volumeSoFar(s.window);
    const move = (s.atrDaily / s.previousClose) * 100;
    return {
      symbol: s.symbol,
      ...(volumeRatio === undefined ? {} : { volumeRatio }),
      dailyMovePct: Number.isFinite(move) ? move : 0,
    };
  });
  const byVolume = positions(
    measured.map((m) => Math.max(1, m.volumeRatio ?? 1)),
  );
  const byMove = positions(measured.map((m) => m.dailyMovePct));
  const { volumeWeight, dailyMoveWeight } = config.dayRank;
  return measured
    .map((m, i) => ({
      ...m,
      score: volumeWeight * byVolume[i] + dailyMoveWeight * byMove[i],
    }))
    .sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol));
}
