import type { Pool } from 'pg';
import type { TradingMode } from '../types/core';
import type {
  EvaluationRow,
  NewsRow,
  OrderRow,
  PickRow,
  PositionRow,
  RiskRow,
  RuleResultRow,
  SignalRow,
  StopMoveRow,
  TimelineInput,
} from './timeline';

const num = (value: string | null | undefined): number | undefined =>
  value === null || value === undefined ? undefined : Number(value);

/** Loads one stock's day for the timeline. SELECT only. */
export class TimelineRepository {
  constructor(private readonly pool: Pool) {}

  async load(
    mode: TradingMode,
    symbol: string,
    date: string,
  ): Promise<TimelineInput> {
    const from = new Date(`${date}T00:00:00+05:30`);
    const to = new Date(from.getTime() + 24 * 60 * 60_000);
    const day = [mode, symbol, from, to];
    const [
      pick,
      evaluations,
      signals,
      risk,
      orders,
      positions,
      stops,
      news,
      levels,
    ] = await Promise.all([
      this.pool.query(
        `SELECT selected, rank, score, rel_volume, gap_pct, avg_range_pct, news_score,
                  sector, excluded_reason, skipped_reason, decided_at
           FROM watchlist WHERE mode = $1 AND symbol = $2 AND trade_date = $3`,
        [mode, symbol, date],
      ),
      this.pool.query(
        `SELECT ts, layer, regime, bias, setup_tried, results, outcome, reason
           FROM rule_evaluations
           WHERE mode = $1 AND symbol = $2 AND ts >= $3 AND ts < $4 ORDER BY ts`,
        day,
      ),
      this.pool.query(
        `SELECT id, created_at, side, setup, entry, stop_loss, risk_per_share, t1, t2
           FROM signals
           WHERE mode = $1 AND symbol = $2 AND created_at >= $3 AND created_at < $4`,
        day,
      ),
      this.pool.query(
        `SELECT r.signal_id, r.decided_at, r.approved, r.quantity, r.checks
           FROM risk_decisions r JOIN signals s ON s.id = r.signal_id
           WHERE r.mode = $1 AND s.symbol = $2 AND r.decided_at >= $3 AND r.decided_at < $4`,
        day,
      ),
      this.pool.query(
        `SELECT id, signal_id, kind, side, status, quantity, filled_qty, avg_price, updated_at
           FROM orders
           WHERE mode = $1 AND symbol = $2 AND created_at >= $3 AND created_at < $4`,
        day,
      ),
      this.pool.query(
        `SELECT id, signal_id, side, quantity, entry_price, stop_loss, t1, t2,
                  exit_price, exit_reason, realized_pnl, opened_at, closed_at
           FROM positions
           WHERE mode = $1 AND symbol = $2 AND opened_at >= $3 AND opened_at < $4`,
        day,
      ),
      this.pool.query(
        `SELECT ts, payload->>'id' AS position_id, payload->>'stopLoss' AS stop_loss
           FROM event_log
           WHERE event = 'position.updated' AND mode = $1 AND payload->>'symbol' = $2
             AND ts >= $3 AND ts < $4
           ORDER BY ts`,
        day,
      ),
      this.pool.query(
        `SELECT announcement_id, published_at, category, sentiment, impact, summary
           FROM news_scores
           WHERE mode = $1 AND symbol = $2 AND published_at >= $3 AND published_at < $4`,
        day,
      ),
      this.pool.query(
        `SELECT snapshot->>'orh' AS orh, snapshot->>'orl' AS orl
           FROM levels_daily WHERE symbol = $1 AND trade_date = $2`,
        [symbol, date],
      ),
    ]);

    const p = pick.rows[0];
    const orh = num(levels.rows[0]?.orh);
    const orl = num(levels.rows[0]?.orl);
    return {
      symbol,
      date,
      ...(p
        ? {
            pick: {
              selected: p.selected,
              ...(p.rank !== null ? { rank: p.rank } : {}),
              score: Number(p.score),
              ...(p.rel_volume !== null
                ? { relVolume: Number(p.rel_volume) }
                : {}),
              ...(p.gap_pct !== null ? { gapPct: Number(p.gap_pct) } : {}),
              ...(p.avg_range_pct !== null
                ? { avgRangePct: Number(p.avg_range_pct) }
                : {}),
              newsScore: Number(p.news_score),
              ...(p.sector ? { sector: p.sector } : {}),
              ...(p.excluded_reason
                ? { excludedReason: p.excluded_reason }
                : {}),
              ...(p.skipped_reason ? { skippedReason: p.skipped_reason } : {}),
              decidedAt: p.decided_at,
            } satisfies PickRow,
          }
        : {}),
      evaluations: evaluations.rows.map(
        (r): EvaluationRow => ({
          ts: r.ts,
          layer: r.layer,
          regime: r.regime,
          bias: r.bias,
          setupTried: r.setup_tried ?? [],
          results: (r.results ?? []) as RuleResultRow[],
          outcome: r.outcome,
          ...(r.reason ? { reason: r.reason } : {}),
        }),
      ),
      signals: signals.rows.map(
        (r): SignalRow => ({
          id: r.id,
          ts: r.created_at,
          side: r.side,
          setup: r.setup,
          entry: Number(r.entry),
          stopLoss: Number(r.stop_loss),
          riskPerShare: Number(r.risk_per_share),
          t1: Number(r.t1),
          t2: Number(r.t2),
        }),
      ),
      risk: risk.rows.map(
        (r): RiskRow => ({
          signalId: r.signal_id,
          ts: r.decided_at,
          approved: r.approved,
          quantity: r.quantity,
          checks: (r.checks ?? []) as RuleResultRow[],
        }),
      ),
      orders: orders.rows.map(
        (r): OrderRow => ({
          id: r.id,
          signalId: r.signal_id,
          kind: r.kind,
          side: r.side,
          status: r.status,
          quantity: r.quantity,
          filledQty: r.filled_qty,
          ...(r.avg_price !== null ? { avgPrice: Number(r.avg_price) } : {}),
          updatedAt: r.updated_at,
        }),
      ),
      positions: positions.rows.map(
        (r): PositionRow => ({
          id: r.id,
          signalId: r.signal_id,
          side: r.side,
          quantity: r.quantity,
          entryPrice: Number(r.entry_price),
          stopLoss: Number(r.stop_loss),
          t1: Number(r.t1),
          t2: Number(r.t2),
          ...(r.exit_price !== null ? { exitPrice: Number(r.exit_price) } : {}),
          ...(r.exit_reason ? { exitReason: r.exit_reason } : {}),
          realizedPnl: Number(r.realized_pnl),
          openedAt: r.opened_at,
          ...(r.closed_at ? { closedAt: r.closed_at } : {}),
        }),
      ),
      stopMoves: stops.rows
        .filter((r) => r.position_id && r.stop_loss !== null)
        .map(
          (r): StopMoveRow => ({
            positionId: r.position_id,
            ts: r.ts,
            stopLoss: Number(r.stop_loss),
          }),
        ),
      news: news.rows.map(
        (r): NewsRow => ({
          id: r.announcement_id,
          ts: r.published_at,
          category: r.category,
          sentiment: Number(r.sentiment),
          impact: r.impact,
          summary: r.summary,
        }),
      ),
      ...(orh !== undefined && orl !== undefined
        ? { openingRange: { high: orh, low: orl } }
        : {}),
    };
  }
}
