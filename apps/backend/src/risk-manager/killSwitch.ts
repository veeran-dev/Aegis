import type { RiskConfig } from '../config/risk';
import type { AccountState } from '../types/risk';
import type { KillSwitchTripped } from '../types/risk';

/** Reasons the kill switch can trip. */
export const KILL_REASONS = {
  dailyLoss: 'daily loss limit',
  lossStreak: 'loss streak limit',
  brokerRejections: 'repeated broker order rejections',
  feedDown: 'market feed down with open positions',
  manual: 'manual',
} as const;

/** Realized + unrealized loss has reached the daily limit. */
export function dailyLossBreached(
  account: Pick<AccountState, 'capital' | 'realizedPnl' | 'unrealizedPnl'>,
  cfg: RiskConfig,
): boolean {
  const loss = -(account.realizedPnl + account.unrealizedPnl);
  return loss >= account.capital * cfg.dailyLossLimitPct;
}

export function lossStreakBreached(
  account: Pick<AccountState, 'lossesInARow'>,
  cfg: RiskConfig,
): boolean {
  return account.lossesInARow >= cfg.maxLossesInARow;
}

export function brokerRejectionsBreached(
  rejections: number,
  cfg: RiskConfig,
): boolean {
  return rejections >= cfg.maxBrokerRejections;
}

export interface KillSwitchDeps {
  /** Tells the rest of the system (Execution squares off, Signal engine stops). */
  announce(event: KillSwitchTripped): void;
  /** Persists the trip so a restart keeps it (daily_state). */
  persist(state: { reason: string; at: Date }): Promise<void>;
  onPersistError(error: unknown): void;
}

/**
 * The kill switch. Once tripped it stays on for the rest of the trading day;
 * there is intentionally no way to switch it off. Only a new trading date
 * clears it.
 */
export class KillSwitch {
  private current: { reason: string; at: Date } | undefined;

  constructor(private readonly deps: KillSwitchDeps) {}

  get isTripped(): boolean {
    return this.current !== undefined;
  }

  get state(): { reason: string; at: Date } | undefined {
    return this.current;
  }

  /** Trips the switch. Returns false if it was already tripped. */
  trip(reason: string, at: Date): boolean {
    if (this.current) return false;
    this.current = { reason, at };
    this.deps.announce({ reason, at });
    this.deps.persist(this.current).catch(this.deps.onPersistError);
    return true;
  }

  /** Clears yesterday's trip. Only for the start of a new trading date. */
  startNewDay(): void {
    this.current = undefined;
  }

  /** Re-applies a trip loaded from storage after a restart and announces it. */
  restore(state: { reason: string; at: Date }): void {
    if (this.current) return;
    this.current = state;
    this.deps.announce(state);
  }
}
