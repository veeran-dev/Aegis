import type { RiskConfig } from '../config/risk';
import type { AccountState, RiskDecision } from '../types/risk';
import type { Signal } from '../types/signal';
import { RISK_CHECKS } from './checks';
import type { MarketView } from './ports';
import { positionSize } from './sizer';

/**
 * The risk decision for one signal: every check always runs, the size is
 * computed, and the signal is approved only if every check passed and the
 * quantity is positive. Pure: the same inputs give the same decision.
 */
export function decideRisk(
  signal: Signal,
  account: AccountState,
  market: MarketView,
  cfg: RiskConfig,
  decidedAt: Date,
): RiskDecision {
  const size = positionSize(signal, account, cfg);
  const checks = RISK_CHECKS.map((check) =>
    check({ signal, account, market, cfg, size }),
  );
  checks.push({
    id: 'QTY_POSITIVE',
    passed: size.quantity > 0,
    detail: `quantity ${size.quantity} (risk ${size.byRisk}, value ${size.byValue}, margin ${size.byMargin}, capital left ${size.byCapital})`,
  });
  const approved = checks.every((check) => check.passed);
  return {
    signalId: signal.id,
    approved,
    quantity: approved ? size.quantity : 0,
    checks,
    decidedAt,
  };
}
