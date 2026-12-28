import {
  picksConfig,
  type HorizonConfig,
  type PicksConfig,
} from '../config/picks';
import type { Side } from '../types/core';
import { featureRows, type FeatureRow } from './features';
import { dot, Ridge } from './model';
import { bestMove, playOut, stopPctOf } from './outcome';
import { trainingPool } from './prices';
import {
  FEATURES,
  type KindModel,
  type PickKind,
  type Prediction,
  type PriceBook,
  type ShareHistory,
  type TargetRecord,
} from './types';

export interface Scored {
  row: FeatureRow;
  /** Output of the model, in ATR (times the root of the sessions). */
  score: number;
  side: Side;
}

/**
 * Predicts the next session (intraday) and the next ten (swing) for every
 * share. It learns only from sessions whose outcome was already known.
 */
export class Predictor {
  private readonly rows = new Map<number, FeatureRow[]>();

  constructor(
    private readonly book: PriceBook,
    private readonly cfg: PicksConfig = picksConfig,
  ) {}

  horizon(kind: PickKind): HorizonConfig {
    return kind === 'INTRADAY' ? this.cfg.intraday : this.cfg.swing;
  }

  /** Feature rows of the training pool of one session, kept for reuse. */
  poolRows(at: number): FeatureRow[] {
    let rows = this.rows.get(at);
    if (!rows) {
      const pool = trainingPool(this.book, at, this.cfg.trainingPool);
      rows = featureRows(this.book, pool, at);
      this.rows.set(at, rows);
    }
    return rows;
  }

  /** Learns from the sessions before `at`, as known after the close of `at`. */
  train(kind: PickKind, at: number): KindModel {
    const { model } = this.cfg;
    const horizon = this.horizon(kind);
    const last = at - horizon.sessions;
    const ridge = new Ridge(FEATURES.length);
    const used: number[] = [];
    for (let t = last; t >= 0 && used.length < model.trainSessions; t -= 1) {
      const rows = this.poolRows(t);
      if (rows.length === 0) break;
      used.push(t);
      const moves = rows.map(({ share }) => this.move(share, t, horizon));
      const known = moves.filter(Number.isFinite);
      const average = known.reduce((a, b) => a + b, 0) / known.length;
      rows.forEach(({ x }, i) => {
        if (Number.isFinite(moves[i])) ridge.add(x, moves[i] - average);
      });
    }
    if (used.length < model.minTrainSessions) {
      throw new Error(
        `Only ${used.length} past sessions to learn from, ${model.minTrainSessions} needed`,
      );
    }
    const weights = ridge.solve(model.ridge);
    return {
      kind,
      weights,
      rows: ridge.rows,
      record: this.bestTarget(kind, weights, used),
    };
  }

  /** The strongest predictions first. Swing only buys. */
  score(
    kind: PickKind,
    weights: readonly number[],
    rows: readonly FeatureRow[],
  ): Scored[] {
    return rows
      .map((row): Scored => {
        const score = dot(weights, row.x);
        return { row, score, side: score < 0 ? 'SELL' : 'BUY' };
      })
      .filter((s) => kind === 'INTRADAY' || s.side === 'BUY')
      .sort(
        (a, b) =>
          Math.abs(b.score) - Math.abs(a.score) ||
          a.row.share.symbol.localeCompare(b.row.share.symbol),
      );
  }

  /** Predictions for `shares` after the close of `at`, one per kind and share. */
  predict(
    trained: KindModel,
    shares: readonly ShareHistory[],
    at: number,
  ): Prediction[] {
    const { kind, weights, record } = trained;
    const horizon = this.horizon(kind);
    const rows = featureRows(this.book, shares, at);
    return this.score(kind, weights, rows).map(({ row, score, side }) => {
      const { share, x } = row;
      const atrPct = (share.atr[at] / share.close[at]) * 100;
      const predictedPct =
        Math.abs(score) * atrPct * Math.sqrt(horizon.sessions);
      const stopPct = stopPctOf(share.atr[at], share.close[at], horizon);
      const sign = side === 'BUY' ? 1 : -1;
      return {
        symbol: share.symbol,
        kind,
        side,
        close: share.close[at],
        atrPct,
        predictedPct,
        predictedNetPct: predictedPct - horizon.costPct,
        stopPct,
        targetPct: stopPct * record.multiple,
        likelyPct: record.likelyAtr * atrPct,
        record,
        drivers: FEATURES.map((name, i) => ({
          name,
          value: x[i],
          effect: weights[i] * x[i] * sign,
        }))
          .filter((d) => d.effect > 0)
          .sort((a, b) => b.effect - a.effect)
          .slice(0, 3),
      };
    });
  }

  /** Move after the next open, in ATR, scaled to one session. */
  private move(s: ShareHistory, t: number, h: HorizonConfig): number {
    let end = NaN;
    for (let i = t + h.sessions; i > t && !Number.isFinite(end); i -= 1) {
      end = s.close[i];
    }
    const y = (end - s.open[t + 1]) / (s.atr[t] * Math.sqrt(h.sessions));
    const { clipAtr } = this.cfg.model;
    return Math.max(-clipAtr, Math.min(clipAtr, y));
  }

  private bestTarget(
    kind: PickKind,
    weights: readonly number[],
    sessions: readonly number[],
  ): TargetRecord {
    const horizon = this.horizon(kind);
    const picks = sessions.flatMap((t) =>
      this.score(kind, weights, this.poolRows(t))
        .slice(0, this.cfg.measuredPerDay)
        .map((s) => ({ ...s, t })),
    );
    const reached = picks
      .flatMap(({ row: { share }, side, t }) => {
        const best = bestMove(share, t, side, horizon.sessions);
        return best === undefined
          ? []
          : [best / ((share.atr[t] / share.close[t]) * 100)];
      })
      .sort((a, b) => a - b);
    const likelyAtr = reached[reached.length >> 1] ?? 0;
    const records = this.cfg.targetMultiples.map((multiple) => {
      let count = 0;
      let targets = 0;
      let stops = 0;
      let net = 0;
      for (const { row, side, t } of picks) {
        const { share } = row;
        const stop = stopPctOf(share.atr[t], share.close[t], horizon);
        const result = playOut(
          share,
          t,
          side,
          stop,
          stop * multiple,
          horizon.sessions,
        );
        if (!result) continue;
        count += 1;
        targets += result.outcome === 'TARGET' ? 1 : 0;
        stops += result.outcome === 'STOP' ? 1 : 0;
        net += result.movePct - horizon.costPct;
      }
      return {
        multiple,
        count,
        targetRate: targets / count,
        stopRate: stops / count,
        meanNetPct: net / count,
        likelyAtr,
      };
    });
    return records.reduce((a, b) => (b.meanNetPct > a.meanNetPct ? b : a));
  }
}
