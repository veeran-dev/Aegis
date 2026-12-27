import { marketConfig, type MarketConfig } from '../config/market';
import { rules, type RulesConfig } from '../config/rules';
import { Atr, type Bar } from '../indicators/atr';
import { Ema } from '../indicators/ema';
import type { Candle, DailyCandle } from '../types/candle';
import type { DailyTrend, DayType, LevelsSnapshot } from '../types/levels';

export class InsufficientDataError extends Error {}

export interface Pivots {
  pivot: number;
  bc: number;
  tc: number;
  cprWidthPct: number;
  r1: number;
  r2: number;
  s1: number;
  s2: number;
}

/** Classic floor pivots and the central pivot range from the previous day. */
export function computePivots(
  high: number,
  low: number,
  close: number,
): Pivots {
  const pivot = (high + low + close) / 3;
  const bc = (high + low) / 2;
  const tc = 2 * pivot - bc;
  return {
    pivot,
    bc,
    tc,
    cprWidthPct: (Math.abs(tc - bc) / pivot) * 100,
    r1: 2 * pivot - low,
    s1: 2 * pivot - high,
    r2: pivot + (high - low),
    s2: pivot - (high - low),
  };
}

/**
 * Swing highs and lows: a high above the `span` days on each side, and a low
 * below them. Each list is sorted ascending with duplicates removed.
 */
export function findSwings(
  daily: readonly Bar[],
  span: number,
): { highs: number[]; lows: number[] } {
  const highs = new Set<number>();
  const lows = new Set<number>();
  for (let i = span; i < daily.length - span; i += 1) {
    const neighbours = [
      ...daily.slice(i - span, i),
      ...daily.slice(i + 1, i + 1 + span),
    ];
    if (neighbours.every((bar) => daily[i].high > bar.high)) {
      highs.add(daily[i].high);
    }
    if (neighbours.every((bar) => daily[i].low < bar.low)) {
      lows.add(daily[i].low);
    }
  }
  const ascending = (values: Set<number>) => [...values].sort((a, b) => a - b);
  return { highs: ascending(highs), lows: ascending(lows) };
}

/** Wilder ATR over `bars`, or undefined if there are not enough bars. */
export function atrWilder(
  bars: readonly Bar[],
  period: number,
): number | undefined {
  const atr = new Atr(period);
  for (const bar of bars) atr.update(bar);
  return atr.isReady() ? atr.value() : undefined;
}

/** Last and previous EMA of `values`, or undefined if too few values. */
export function emaLastTwo(
  values: readonly number[],
  period: number,
): { last: number; previous: number } | undefined {
  if (values.length <= period) return undefined;
  const ema = new Ema(period);
  let previous = Number.NaN;
  for (const value of values) {
    previous = ema.value();
    ema.update(value);
  }
  return { last: ema.value(), previous };
}

/**
 * Merges levels into zones: consecutive levels (sorted) closer than
 * `threshold` form one zone, represented by the average of its members.
 */
export function mergeZones(
  levels: readonly number[],
  threshold: number,
): number[] {
  const sorted = [...new Set(levels)].sort((a, b) => a - b);
  const groups: number[][] = [];
  for (const level of sorted) {
    const group = groups[groups.length - 1];
    if (group && level - group[group.length - 1] < threshold) group.push(level);
    else groups.push([level]);
  }
  return groups.map(
    (group) => group.reduce((sum, level) => sum + level, 0) / group.length,
  );
}

export function dayTypeFromCpr(
  cprWidthPct: number,
  cpr: RulesConfig['cpr'] = rules.cpr,
): DayType {
  if (cprWidthPct < cpr.narrowPct) return 'TREND_LIKELY';
  if (cprWidthPct > cpr.widePct) return 'RANGE_LIKELY';
  return 'NORMAL';
}

/** UP: close above a rising EMA20; DOWN: below a falling EMA20; else FLAT. */
export function dailyTrendOf(
  close: number,
  ema: { last: number; previous: number },
): DailyTrend {
  if (close > ema.last && ema.last > ema.previous) return 'UP';
  if (close < ema.last && ema.last < ema.previous) return 'DOWN';
  return 'FLAT';
}

export interface LevelsInput {
  symbol: string;
  /** IST trading date the levels are for, YYYY-MM-DD. */
  tradeDate: string;
  /** Daily candles before `tradeDate`, oldest first. */
  daily: readonly DailyCandle[];
  /** Previous day's 5m ATR14. */
  atr5: number;
}

function baseLevels(s: LevelsSnapshot): number[] {
  return [
    s.pdh,
    s.pdl,
    s.pdc,
    s.pivot,
    s.tc,
    s.bc,
    s.r1,
    s.r2,
    s.s1,
    s.s2,
    ...s.dailySwings,
    ...(s.orh !== undefined ? [s.orh] : []),
    ...(s.orl !== undefined ? [s.orl] : []),
  ];
}

/** Computes every pre-market level for one symbol. Throws on missing data. */
export function buildLevelsSnapshot(
  input: LevelsInput,
  config: MarketConfig = marketConfig,
  cpr: RulesConfig['cpr'] = rules.cpr,
): LevelsSnapshot {
  const { daily } = input;
  const { minDailyCandles, swingSpan, zoneMergeAtrFraction } = config.levels;
  if (daily.length < minDailyCandles) {
    throw new InsufficientDataError(
      `${input.symbol}: ${daily.length} daily candles, need ${minDailyCandles}`,
    );
  }
  if (!Number.isFinite(input.atr5) || input.atr5 <= 0) {
    throw new InsufficientDataError(`${input.symbol}: no usable 5m ATR`);
  }
  const atrDaily = atrWilder(daily, rules.atr.period);
  const ema = emaLastTwo(
    daily.map((c) => c.close),
    rules.ema.slow,
  );
  if (atrDaily === undefined || ema === undefined) {
    throw new InsufficientDataError(
      `${input.symbol}: daily indicators not warm`,
    );
  }

  const previous = daily[daily.length - 1];
  const swings = findSwings(daily, swingSpan);
  const pivots = computePivots(previous.high, previous.low, previous.close);
  const snapshot: LevelsSnapshot = {
    symbol: input.symbol,
    tradeDate: input.tradeDate,
    pdh: previous.high,
    pdl: previous.low,
    pdc: previous.close,
    ...pivots,
    dailySwings: [...swings.highs, ...swings.lows].sort((a, b) => a - b),
    swingHighs: swings.highs,
    swingLows: swings.lows,
    atrDaily,
    atr5: input.atr5,
    dailyEma20: ema.last,
    dailyTrend: dailyTrendOf(previous.close, ema),
    dayType: dayTypeFromCpr(pivots.cprWidthPct, cpr),
    zones: [],
  };
  return {
    ...snapshot,
    zones: mergeZones(baseLevels(snapshot), zoneMergeAtrFraction * input.atr5),
  };
}

/**
 * Adds the opening range (first three 5m candles) and the gap to the
 * snapshot, and re-merges the zones with ORH/ORL included.
 */
export function applyOpeningRange(
  snapshot: LevelsSnapshot,
  candles: readonly Candle[],
  config: MarketConfig = marketConfig,
): LevelsSnapshot {
  const needed = config.levels.openingRangeCandles;
  if (candles.length !== needed) {
    throw new InsufficientDataError(
      `${snapshot.symbol}: ${candles.length} opening candles, need ${needed}`,
    );
  }
  const orh = Math.max(...candles.map((c) => c.high));
  const orl = Math.min(...candles.map((c) => c.low));
  const withRange: LevelsSnapshot = {
    ...snapshot,
    orh,
    orl,
    orSize: orh - orl,
    gapPct: ((candles[0].open - snapshot.pdc) / snapshot.pdc) * 100,
  };
  return {
    ...withRange,
    zones: mergeZones(
      baseLevels(withRange),
      config.levels.zoneMergeAtrFraction * snapshot.atr5,
    ),
  };
}
