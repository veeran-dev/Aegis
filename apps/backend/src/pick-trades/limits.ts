import { riskConfig, type RiskConfig } from '../config/risk';
import { swingRiskConfig } from '../config/swingRisk';
import { RISK_CHECKS } from '../risk-manager/checks';
import type { MarketView } from '../risk-manager/ports';
import { positionSize } from '../risk-manager/sizer';
import { istDate } from '../clock/ist';
import type { Position } from '../types/order';
import type { AccountState, RiskCheckResult } from '../types/risk';
import type { Signal } from '../types/signal';
import { exitPrices } from './plan';
import {
  isEntered,
  isOpen,
  type EnteredTrade,
  type PickTrade,
  type PickTradeKind,
} from './types';

/**
 * Swing picks are held for days with a wide stop, so the limits that only make
 * sense for a trade closed the same day come from swingRisk.ts. Everything
 * else is risk.ts, for both kinds.
 */
const swingLimits: RiskConfig = {
  ...riskConfig,
  maxOpenPositions: swingRiskConfig.maxOpenPositions as 2,
  maxStopDistancePct: swingRiskConfig.emergencyStopPct as 0.015,
  /** Delivery shares are paid in full. */
  marginFactor: 1 as 0.2,
};
/** The sum of all stops is held against one day's loss limit: intraday only. */
const INTRADAY_ONLY = new Set(['TOTAL_OPEN_RISK']);

export const limitsFor = (kind: PickTradeKind): RiskConfig =>
  kind === 'SWING' ? swingLimits : riskConfig;

const toPosition = (t: EnteredTrade): Position => ({
  id: t.symbol,
  signalId: t.symbol,
  symbol: `NSE:${t.symbol}`,
  side: t.side,
  state: 'OPEN_FULL',
  quantity: t.quantity,
  entryPrice: t.entryPrice,
  stopLoss: t.stopPrice,
  t1: t.targetPrice,
  t2: t.targetPrice,
  realizedPnl: 0,
  openedAt: t.enteredAt,
});

/** The account of one kind of pick, kept apart from the intraday system's. */
export function accountOf(
  kind: PickTradeKind,
  trades: readonly PickTrade[],
  now: Date,
  killSwitch: boolean,
): AccountState {
  const today = istDate(now);
  const mine = trades.filter((t) => t.kind === kind).filter(isEntered);
  const open = mine.filter(isOpen);
  const closed = mine
    .filter((t) => t.status === 'CLOSED' && t.closedOn === today)
    .sort((a, b) => Number(a.exitedAt) - Number(b.exitedAt));
  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
  const lastWin = closed.map((t) => (t.netPnl ?? 0) >= 0).lastIndexOf(true);
  const cfg = limitsFor(kind);
  return {
    capital: cfg.capital,
    availableMargin:
      cfg.capital -
      sum(open.map((t) => t.quantity * t.entryPrice * cfg.marginFactor)),
    realizedPnl: sum(closed.map((t) => t.netPnl ?? 0)),
    unrealizedPnl: sum(
      open.map(
        (t) =>
          ((t.lastPrice ?? t.entryPrice) - t.entryPrice) *
          t.quantity *
          (t.side === 'BUY' ? 1 : -1),
      ),
    ),
    openPositions: open.map(toPosition),
    pending: [],
    tradesToday: mine.filter((t) => t.tradeDate === today).length,
    lossesInARow: closed.length - 1 - lastWin,
    killSwitch,
    lastStopOutAt: Object.fromEntries(
      closed
        .filter((t) => t.exitReason === 'STOP')
        .map((t) => [`NSE:${t.symbol}`, t.exitedAt as Date]),
    ),
  };
}

export interface EntryDecision {
  approved: boolean;
  quantity: number;
  stop: number;
  target: number;
  failed: RiskCheckResult[];
}

/**
 * Runs the risk manager's own checks on a pick at the price it would get now.
 * The quantity is the pick's own, or less when a limit allows less.
 */
export function decideEntry(
  pick: PickTrade,
  entry: number,
  trades: readonly PickTrade[],
  market: Omit<MarketView, 'relatedHolding'>,
  killSwitch: boolean,
): EntryDecision {
  const { stop, target } = exitPrices(pick, entry);
  const account = accountOf(pick.kind, trades, market.now, killSwitch);
  const cfg = limitsFor(pick.kind);
  const related = trades.find(
    (t) =>
      isOpen(t) &&
      t.kind === pick.kind &&
      t.symbol !== pick.symbol &&
      (!t.industry || !pick.industry || t.industry === pick.industry),
  );
  const signal: Signal = {
    id: `${pick.tradeDate}:${pick.symbol}`,
    symbol: `NSE:${pick.symbol}`,
    side: pick.side,
    setup: 'DAILY_PICK',
    entryType: 'LIMIT',
    entry,
    stopLoss: stop,
    riskPerShare: Math.abs(entry - stop),
    t1: target,
    t2: target,
    sizeMultiplier: 1,
    validUntil: market.now,
    newsScore: 0,
    regime: 'SIDEWAYS',
    rules: [],
    rulesVersion: 'daily-picks',
    createdAt: market.now,
  };
  const allowed = positionSize(signal, account, cfg);
  const size = {
    ...allowed,
    quantity: Math.min(allowed.quantity, pick.plannedQuantity),
  };
  const view: MarketView = {
    ...market,
    ...(related
      ? {
          relatedHolding: {
            symbol: related.symbol,
            reason: related.industry
              ? `same industry (${related.industry})`
              : 'industry unknown',
          },
        }
      : {}),
  };
  const failed = RISK_CHECKS.map((check) =>
    check({ signal, account, market: view, cfg, size }),
  ).filter(
    (r) => !r.passed && !(pick.kind === 'SWING' && INTRADAY_ONLY.has(r.id)),
  );
  // One stock is held once, whichever kind of pick it was.
  if (trades.some((t) => isOpen(t) && t.symbol === pick.symbol)) {
    if (!failed.some((r) => r.id === 'ONE_POSITION_PER_SYMBOL')) {
      failed.push({
        id: 'ONE_POSITION_PER_SYMBOL',
        passed: false,
        detail: `${pick.symbol} is already held`,
      });
    }
  }
  if (size.quantity <= 0) {
    failed.push({
      id: 'QTY_POSITIVE',
      passed: false,
      detail: 'the limits allow no share',
    });
  }
  return {
    approved: failed.length === 0,
    quantity: size.quantity,
    stop,
    target,
    failed,
  };
}
