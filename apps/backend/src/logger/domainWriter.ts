import type { Pool } from 'pg';
import type { BusObserver } from '../bus/bus';
import type { AnyEnvelope } from '../bus/envelope';
import type { TradingMode } from '../types/core';
import type { AppLogger } from './appLogger';

type Query = Pick<Pool, 'query'>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Writes the domain tables (signals, risk_decisions, orders, positions,
 * rule_evaluations) from bus events, in event order. A failing write is
 * logged and skipped: persistence must never disturb trading. Orders and
 * positions whose signal is not a stored signal (for example a manual broker
 * position) are skipped because of the foreign key.
 */
export class DomainWriter {
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly pool: Query,
    private readonly mode: TradingMode,
    private readonly logger: AppLogger,
  ) {}

  attach(bus: BusObserver): void {
    bus.onAny((envelope) => {
      this.chain = this.chain.then(() => this.write(envelope));
    });
  }

  settle(): Promise<void> {
    return this.chain;
  }

  private async write(envelope: AnyEnvelope): Promise<void> {
    try {
      await this.route(envelope);
    } catch (error) {
      this.logger.error('Domain write failed', {
        event: envelope.type,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async route(envelope: AnyEnvelope): Promise<void> {
    switch (envelope.type) {
      case 'signal.created':
        return this.signal(envelope.payload);
      case 'risk.approved':
      case 'risk.rejected':
        return this.riskDecision(envelope.payload);
      case 'order.updated':
        return this.order(envelope.payload);
      case 'position.opened':
      case 'position.updated':
      case 'position.closed':
        return this.position(envelope.payload);
      case 'rule.evaluated':
        return this.ruleEvaluation(envelope.payload);
      case 'watchlist.selected':
        return this.watchlist(envelope.payload);
      default:
        return;
    }
  }

  private async signal(
    s: Extract<AnyEnvelope, { type: 'signal.created' }>['payload'],
  ): Promise<void> {
    await this.pool.query(
      `INSERT INTO signals
         (id, mode, symbol, side, setup, entry_type, entry, stop_loss, risk_per_share,
          t1, t2, size_multiplier, valid_until, news_score, regime, rules,
          rules_version, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
       ON CONFLICT (id) DO NOTHING`,
      [
        s.id,
        this.mode,
        s.symbol,
        s.side,
        s.setup,
        s.entryType,
        s.entry,
        s.stopLoss,
        s.riskPerShare,
        s.t1,
        s.t2,
        s.sizeMultiplier,
        s.validUntil,
        s.newsScore,
        s.regime,
        JSON.stringify(s.rules),
        s.rulesVersion,
        s.createdAt,
      ],
    );
  }

  private async riskDecision(
    verdict: Extract<AnyEnvelope, { type: 'risk.approved' }>['payload'],
  ): Promise<void> {
    const d = verdict.decision;
    await this.pool.query(
      `INSERT INTO risk_decisions (signal_id, mode, approved, quantity, checks, decided_at)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (signal_id) DO UPDATE SET
         approved = EXCLUDED.approved, quantity = EXCLUDED.quantity,
         checks = EXCLUDED.checks, decided_at = EXCLUDED.decided_at`,
      [
        d.signalId,
        this.mode,
        d.approved,
        d.quantity,
        JSON.stringify(d.checks),
        d.decidedAt,
      ],
    );
  }

  private async order(
    o: Extract<AnyEnvelope, { type: 'order.updated' }>['payload'],
  ): Promise<void> {
    if (!UUID.test(o.signalId)) return;
    await this.pool.query(
      `INSERT INTO orders
         (id, mode, signal_id, broker_order_id, symbol, side, kind, order_type,
          quantity, price, trigger_price, status, filled_qty, avg_price,
          created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
       ON CONFLICT (id) DO UPDATE SET
         broker_order_id = EXCLUDED.broker_order_id, quantity = EXCLUDED.quantity,
         price = EXCLUDED.price, trigger_price = EXCLUDED.trigger_price,
         status = EXCLUDED.status, filled_qty = EXCLUDED.filled_qty,
         avg_price = EXCLUDED.avg_price, updated_at = EXCLUDED.updated_at`,
      [
        o.id,
        this.mode,
        o.signalId,
        o.brokerOrderId ?? null,
        o.symbol,
        o.side,
        o.kind,
        o.orderType,
        o.quantity,
        o.price ?? null,
        o.triggerPrice ?? null,
        o.status,
        o.filledQty,
        o.avgPrice ?? null,
        o.createdAt,
        o.updatedAt,
      ],
    );
  }

  private async position(
    p: Extract<AnyEnvelope, { type: 'position.opened' }>['payload'],
  ): Promise<void> {
    if (!UUID.test(p.signalId)) return;
    await this.pool.query(
      `INSERT INTO positions
         (id, mode, signal_id, symbol, side, state, quantity, entry_price, stop_loss,
          t1, t2, exit_price, exit_reason, realized_pnl, opened_at, closed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
       ON CONFLICT (id) DO UPDATE SET
         state = EXCLUDED.state, stop_loss = EXCLUDED.stop_loss,
         t1 = EXCLUDED.t1, t2 = EXCLUDED.t2,
         exit_price = EXCLUDED.exit_price, exit_reason = EXCLUDED.exit_reason,
         realized_pnl = EXCLUDED.realized_pnl, closed_at = EXCLUDED.closed_at`,
      [
        p.id,
        this.mode,
        p.signalId,
        p.symbol,
        p.side,
        p.state,
        p.quantity,
        p.entryPrice,
        p.stopLoss,
        p.t1,
        p.t2,
        p.exitPrice ?? null,
        p.exitReason ?? null,
        p.realizedPnl,
        p.openedAt,
        p.closedAt ?? null,
      ],
    );
  }

  private async ruleEvaluation(
    e: Extract<AnyEnvelope, { type: 'rule.evaluated' }>['payload'],
  ): Promise<void> {
    await this.pool.query(
      `INSERT INTO rule_evaluations
         (ts, mode, symbol, layer, regime, bias, setup_tried, results, outcome, reason)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        e.ts,
        this.mode,
        e.symbol,
        e.layer,
        e.regime ?? 'UNKNOWN',
        e.bias,
        e.setupTried,
        JSON.stringify(e.results),
        e.outcome,
        e.reason ?? null,
      ],
    );
  }

  private async watchlist(
    e: Extract<AnyEnvelope, { type: 'watchlist.selected' }>['payload'],
  ): Promise<void> {
    for (const c of e.candidates) {
      await this.pool.query(
        `INSERT INTO watchlist
           (trade_date, mode, symbol, stage, selected, rank, score, prev_close,
            rel_volume, avg_range_pct, gap_pct, imbalance, news_score, sector,
            fundamental_tier, excluded_reason, skipped_reason, decided_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
         ON CONFLICT (trade_date, mode, symbol) DO UPDATE SET
           stage = EXCLUDED.stage, selected = EXCLUDED.selected,
           rank = EXCLUDED.rank, score = EXCLUDED.score,
           prev_close = EXCLUDED.prev_close, rel_volume = EXCLUDED.rel_volume,
           avg_range_pct = EXCLUDED.avg_range_pct, gap_pct = EXCLUDED.gap_pct,
           imbalance = EXCLUDED.imbalance, news_score = EXCLUDED.news_score,
           sector = EXCLUDED.sector,
           fundamental_tier = EXCLUDED.fundamental_tier,
           excluded_reason = EXCLUDED.excluded_reason,
           skipped_reason = EXCLUDED.skipped_reason,
           decided_at = EXCLUDED.decided_at`,
        [
          e.tradeDate,
          this.mode,
          c.symbol,
          e.stage,
          c.selected,
          c.rank ?? null,
          c.score,
          c.prevClose ?? null,
          c.relVolume ?? null,
          c.avgRangePct ?? null,
          c.gapPct ?? null,
          c.imbalance ?? null,
          c.newsScore,
          c.sector ?? null,
          c.fundamentalTier,
          c.excludedReason ?? null,
          c.skippedReason ?? null,
          e.decidedAt,
        ],
      );
    }
  }
}
