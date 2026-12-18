import { analyticsConfig } from '../config/costs';
import { istDate, istMinutesOfDay, parseHhmm } from '../clock/ist';
import type { Candle } from '../types/candle';
import type { Position } from '../types/order';
import type { Signal } from '../types/signal';
import { computeCosts, ratesFor } from './costs';
import type {
  MarketAlignment,
  NewsBucket,
  TimeBucket,
  TradeFact,
} from './types';

const MINUTE_MS = 60_000;
const IST_OFFSET_MINUTES = 330;

const TIME_BUCKETS: ReadonlyArray<readonly [string, string, TimeBucket]> = [
  ['09:30', '10:00', '09:30-10:00'],
  ['10:00', '11:00', '10:00-11:00'],
  ['11:00', '12:00', '11:00-12:00'],
  ['12:00', '13:00', '12:00-13:00'],
  ['13:00', '14:00', '13:00-14:00'],
  ['14:00', '14:45', '14:00-14:45'],
];

export function timeBucketOf(at: Date): TimeBucket {
  const minutes = istMinutesOfDay(at);
  const bucket = TIME_BUCKETS.find(
    ([from, to]) => minutes >= parseHhmm(from) && minutes < parseHhmm(to),
  );
  return bucket?.[2] ?? 'OTHER';
}

/** News in the trade's favour is always positive, so short trades flip the sign. */
export function newsBucketOf(score: number, side: 'BUY' | 'SELL'): NewsBucket {
  const { strong, mild } = analyticsConfig.newsBuckets;
  const favour = side === 'BUY' ? score : -score;
  if (favour === 0) return 'NONE';
  if (favour <= -strong) return 'STRONG_NEG';
  if (favour < -mild) return 'NEG';
  if (favour < mild) return 'NEUTRAL';
  if (favour < strong) return 'POS';
  return 'STRONG_POS';
}

export function alignmentOf(
  side: 'BUY' | 'SELL',
  regime: string,
): MarketAlignment {
  if (regime === 'TREND_UP') return side === 'BUY' ? 'WITH' : 'AGAINST';
  if (regime === 'TREND_DOWN') return side === 'SELL' ? 'WITH' : 'AGAINST';
  return 'SIDEWAYS';
}

/** Worst and best price move during the trade, in R (maeR <= 0 <= mfeR). */
export function excursions(
  side: 'BUY' | 'SELL',
  entry: number,
  riskPerShare: number,
  candles: readonly Pick<Candle, 'high' | 'low'>[],
): { maeR: number; mfeR: number } {
  if (candles.length === 0 || riskPerShare <= 0) return { maeR: 0, mfeR: 0 };
  const dir = side === 'BUY' ? 1 : -1;
  const lows = candles.map((c) => c.low);
  const highs = candles.map((c) => c.high);
  const worst = side === 'BUY' ? Math.min(...lows) : Math.max(...highs);
  const best = side === 'BUY' ? Math.max(...highs) : Math.min(...lows);
  return {
    maeR: Math.min(0, (dir * (worst - entry)) / riskPerShare),
    mfeR: Math.max(0, (dir * (best - entry)) / riskPerShare),
  };
}

/** The part of a 5m candle the excursion maths needs. */
export type ExcursionCandle = Pick<Candle, 'start' | 'high' | 'low'>;

export interface TradeFactInput {
  position: Position;
  signal: Signal;
  mode: TradeFact['mode'];
  /** 5m candles covering the holding period. */
  candles: readonly ExcursionCandle[];
}

/** Returns undefined for a position that is not closed with an exit price. */
export function buildTradeFact(input: TradeFactInput): TradeFact | undefined {
  const { position: p, signal: s } = input;
  if (p.exitPrice === undefined || !p.closedAt || !p.exitReason) {
    return undefined;
  }
  const closedAt = p.closedAt;
  const dir = p.side === 'BUY' ? 1 : -1;
  const tradeDate = istDate(p.openedAt);
  const buyValue = (p.side === 'BUY' ? p.entryPrice : p.exitPrice) * p.quantity;
  const sellValue =
    (p.side === 'BUY' ? p.exitPrice : p.entryPrice) * p.quantity;
  const costs = computeCosts(buyValue, sellValue, ratesFor(tradeDate));

  // Realised P&L from the executor already accounts for partial exits.
  const grossPnl = p.realizedPnl;
  const netPnl = grossPnl - costs.total;
  const riskPerShare = Math.abs(p.entryPrice - s.stopLoss);
  const riskAmount = riskPerShare * p.quantity;

  const entrySlippage = dir * (p.entryPrice - s.entry);
  const exitSlippage =
    p.exitReason === 'STOP'
      ? dir * (p.stopLoss - p.exitPrice)
      : p.exitReason === 'TARGET'
      ? dir * (p.t2 - p.exitPrice)
      : 0;

  const held = input.candles.filter(
    (c) =>
      c.start.getTime() + 5 * MINUTE_MS > p.openedAt.getTime() &&
      c.start.getTime() < closedAt.getTime(),
  );
  const { maeR, mfeR } = excursions(p.side, p.entryPrice, riskPerShare, held);
  const weekday =
    ((new Date(
      p.openedAt.getTime() + IST_OFFSET_MINUTES * MINUTE_MS,
    ).getUTCDay() +
      6) %
      7) +
    1;

  return {
    positionId: p.id,
    signalId: s.id,
    mode: input.mode,
    tradeDate,
    symbol: p.symbol,
    side: p.side,
    setup: s.setup,
    quantity: p.quantity,
    plannedEntry: s.entry,
    actualEntry: p.entryPrice,
    initialStop: s.stopLoss,
    target: s.t2,
    exitPrice: p.exitPrice,
    exitReason: p.exitReason,
    turnover: buyValue + sellValue,
    costs,
    grossPnl,
    netPnl,
    riskPerShare,
    riskAmount,
    rMultiple: riskAmount > 0 ? netPnl / riskAmount : 0,
    grossR: riskAmount > 0 ? grossPnl / riskAmount : 0,
    entrySlippage,
    exitSlippage,
    slippageCost: (entrySlippage + exitSlippage) * p.quantity,
    maeR,
    mfeR,
    openedAt: p.openedAt.toISOString(),
    closedAt: closedAt.toISOString(),
    holdingMinutes: (closedAt.getTime() - p.openedAt.getTime()) / MINUTE_MS,
    timeBucket: timeBucketOf(p.openedAt),
    weekday,
    regime: s.regime,
    alignment: alignmentOf(p.side, s.regime),
    newsScore: s.newsScore,
    newsBucket: newsBucketOf(s.newsScore, p.side),
  };
}
