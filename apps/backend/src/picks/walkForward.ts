import { picksConfig, type PicksConfig } from '../config/picks';
import { playOut, stopPctOf } from './outcome';
import { Predictor } from './predict';
import type { KindModel, PickKind, PriceBook } from './types';

export interface PastPick {
  date: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  /** 1 = strongest prediction of the day. */
  place: number;
  predictedPct: number;
  outcome: string;
  netPct: number;
  /** Result of the average share of the pool, same side and rules. */
  poolNetPct: number;
  /** How often the target should be reached, as shown before the trade. */
  promisedRate: number;
}

export interface WalkResult {
  kind: PickKind;
  sessions: number;
  picks: PastPick[];
}

/**
 * Makes the list of each past day as it would have been made that evening:
 * the model is refitted monthly on earlier sessions only.
 */
export function walkForward(
  book: PriceBook,
  kind: PickKind,
  from: string,
  perDay: number,
  cfg: PicksConfig = picksConfig,
): WalkResult {
  const predictor = new Predictor(book, cfg);
  const horizon = predictor.horizon(kind);
  const picks: PastPick[] = [];
  let sessions = 0;
  let trained: KindModel | undefined;
  let month = '';
  const start = book.dates.findIndex((d) => d >= from);
  if (start < 0) throw new Error(`No sessions from ${from}`);
  for (let t = start; t + horizon.sessions < book.dates.length; t += 1) {
    const date = book.dates[t];
    if (!trained || date.slice(0, 7) !== month) {
      trained = predictor.train(kind, t);
      month = date.slice(0, 7);
    }
    const { weights, record } = trained;
    const rows = predictor.poolRows(t);
    sessions += 1;
    const net = (
      share: (typeof rows)[number]['share'],
      side: 'BUY' | 'SELL',
    ) => {
      const stop = stopPctOf(share.atr[t], share.close[t], horizon);
      const result = playOut(
        share,
        t,
        side,
        stop,
        stop * record.multiple,
        horizon.sessions,
      );
      return result && { ...result, net: result.movePct - horizon.costPct };
    };
    const pool = new Map<string, number>();
    const poolNet = (side: 'BUY' | 'SELL'): number => {
      let value = pool.get(side);
      if (value === undefined) {
        const all = rows.flatMap((r) => net(r.share, side)?.net ?? []);
        value = all.reduce((a, b) => a + b, 0) / all.length;
        pool.set(side, value);
      }
      return value;
    };
    predictor
      .score(kind, weights, rows)
      .slice(0, perDay)
      .forEach(({ row: { share }, score, side }, i) => {
        const result = net(share, side);
        if (!result) return;
        picks.push({
          date,
          symbol: share.symbol,
          side,
          place: i + 1,
          predictedPct:
            Math.abs(score) *
            (share.atr[t] / share.close[t]) *
            100 *
            Math.sqrt(horizon.sessions),
          outcome: result.outcome,
          netPct: result.net,
          poolNetPct: poolNet(side),
          promisedRate: record.targetRate,
        });
      });
  }
  return { kind, sessions, picks };
}

export interface WalkSummary {
  picks: number;
  winRate: number;
  targetRate: number;
  promisedRate: number;
  meanNetPct: number;
  /** t of the average, one value a block of `blockSessions` days. */
  t: number;
  overPoolPct: number;
  overPoolT: number;
}

const average = (v: readonly number[]): number =>
  v.reduce((a, b) => a + b, 0) / v.length;

function tValue(values: readonly number[]): number {
  if (values.length < 3) return NaN;
  const m = average(values);
  const variance =
    values.reduce((a, v) => a + (v - m) ** 2, 0) / (values.length - 1);
  return m / Math.sqrt(variance / values.length);
}

/** Days are grouped, because trades that overlap are not separate evidence. */
export function summarizeWalk(
  picks: readonly PastPick[],
  blockSessions: number,
): WalkSummary {
  const dates = [...new Set(picks.map((p) => p.date))].sort();
  const blockOf = new Map(
    dates.map((d, i) => [d, Math.floor(i / blockSessions)]),
  );
  const blocks = new Map<number, PastPick[]>();
  for (const p of picks) {
    const key = blockOf.get(p.date) as number;
    const list = blocks.get(key) ?? [];
    list.push(p);
    blocks.set(key, list);
  }
  const perBlock = (value: (p: PastPick) => number) =>
    [...blocks.values()].map((list) => average(list.map(value)));
  const share = (test: (p: PastPick) => boolean) =>
    picks.filter(test).length / picks.length;
  return {
    picks: picks.length,
    winRate: share((p) => p.netPct > 0),
    targetRate: share((p) => p.outcome === 'TARGET'),
    promisedRate: average(picks.map((p) => p.promisedRate)),
    meanNetPct: average(picks.map((p) => p.netPct)),
    t: tValue(perBlock((p) => p.netPct)),
    overPoolPct: average(picks.map((p) => p.netPct - p.poolNetPct)),
    overPoolT: tValue(perBlock((p) => p.netPct - p.poolNetPct)),
  };
}
