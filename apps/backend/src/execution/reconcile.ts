import type { BrokerOrder, BrokerPosition } from './broker';
import { isTerminal } from './broker';
import type { PositionCtx } from './positionMachine';
import { buildTag, shortId } from './orderTag';

export interface ReconcilePlan {
  /** Open positions with no live protective stop at the broker. */
  missingStops: string[];
  /** Broker positions that Execution did not open (manual trades). */
  unknownPositions: BrokerPosition[];
  /** Positions where the broker's quantity differs from ours. */
  quantityMismatches: Array<{ signalId: string; ours: number; broker: number }>;
  /** Positions we think are open that the broker reports flat. */
  closedAtBroker: string[];
}

const isOpenState = (ctx: PositionCtx): boolean =>
  ctx.state === 'OPEN_FULL' || ctx.state === 'OPEN_HALF_BE';

/**
 * Compares what Execution believes with the broker's truth (positions and
 * order book) and says what is wrong. Pure; the executor decides the fix.
 */
export function planReconcile(
  tracked: readonly PositionCtx[],
  brokerPositions: readonly BrokerPosition[],
  brokerOrders: readonly BrokerOrder[],
): ReconcilePlan {
  const trackedSymbols = new Set(tracked.map((ctx) => ctx.symbol));
  const plan: ReconcilePlan = {
    missingStops: [],
    unknownPositions: brokerPositions.filter(
      (position) =>
        position.netQty !== 0 && !trackedSymbols.has(position.symbol),
    ),
    quantityMismatches: [],
    closedAtBroker: [],
  };

  for (const ctx of tracked.filter(isOpenState)) {
    const broker = brokerPositions.find((p) => p.symbol === ctx.symbol);
    const brokerQty = Math.abs(broker?.netQty ?? 0);
    if (brokerQty === 0) {
      plan.closedAtBroker.push(ctx.signalId);
      continue;
    }
    if (brokerQty !== ctx.openQty) {
      plan.quantityMismatches.push({
        signalId: ctx.signalId,
        ours: ctx.openQty,
        broker: brokerQty,
      });
    }
    const stop = brokerOrders.find(
      (order) =>
        (order.tag === buildTag(shortId(ctx.signalId), 'S') ||
          order.tag === `${ctx.signalId}:STOP`) &&
        !isTerminal(order.status),
    );
    if (!stop) plan.missingStops.push(ctx.signalId);
  }
  return plan;
}
