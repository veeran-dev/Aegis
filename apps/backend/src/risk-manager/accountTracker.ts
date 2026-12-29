import type { NewsScore } from '../types/news';
import type { Position } from '../types/order';
import type { AccountState, PendingEntry } from '../types/risk';
import type { DailyState, NewsFlag } from './ports';

const MAX_NEWS_FLAGS = 200;
const MINUTE_MS = 60_000;

/**
 * The risk manager's view of the trading day, folded from events. It owns the
 * state behind `AccountState`: open positions, approved-but-unfilled entries,
 * counters, P&L, and recent high-impact news.
 */
export class AccountTracker {
  private readonly positions = new Map<string, Position>();
  private readonly pending = new Map<string, PendingEntry>();
  private lastStopOutAt: Record<string, Date> = {};
  private news: NewsFlag[] = [];
  /** Profit or loss after charges, restored from before a restart today. */
  private restoredPnl = 0;
  /** Realized P&L reported by Execution since it started, before charges. */
  private reportedPnl = 0;
  /** Closed trades since the start or restart: P&L before charges, and charges. */
  private closedPnl = 0;
  private closedCharges = 0;
  private unrealizedPnl = 0;
  private tradesToday = 0;
  private lossesInARow = 0;
  private availableMargin = 0;
  private killSwitch = false;

  constructor(private readonly capital: number) {}

  /** Re-applies the persisted part of the day after a restart. */
  restore(state: DailyState): void {
    this.restoredPnl = state.realizedPnl;
    this.tradesToday = state.tradesTaken;
    this.lossesInARow = state.lossesInARow;
    this.killSwitch = state.killSwitch;
  }

  /**
   * Clears yesterday's counters, P&L, cooldowns and kill switch. A position
   * that is still open stays, so it keeps counting against the limits.
   */
  startNewDay(): void {
    this.pending.clear();
    this.lastStopOutAt = {};
    this.restoredPnl = 0;
    this.reportedPnl = 0;
    this.closedPnl = 0;
    this.closedCharges = 0;
    this.unrealizedPnl = 0;
    this.tradesToday = 0;
    this.lossesInARow = 0;
    this.killSwitch = false;
  }

  setKillSwitch(on: boolean): void {
    this.killSwitch = on;
  }

  setMargin(available: number): void {
    this.availableMargin = available;
  }

  onPnl(realized: number, unrealized: number): void {
    this.reportedPnl = realized;
    this.unrealizedPnl = unrealized;
  }

  onPositionOpened(position: Position): void {
    this.positions.set(position.id, position);
    this.release(position.signalId);
    this.tradesToday += 1;
  }

  onPositionUpdated(position: Position): void {
    if (this.positions.has(position.id))
      this.positions.set(position.id, position);
  }

  /**
   * Counts a closed trade after its charges: a small profit that the charges
   * use up is a loss. Returns true if it was a position we were tracking.
   */
  onPositionClosed(position: Position, at: Date, charges: number): boolean {
    const known = this.positions.delete(position.id);
    this.closedPnl += position.realizedPnl;
    this.closedCharges += charges;
    const net = position.realizedPnl - charges;
    this.lossesInARow = net < 0 ? this.lossesInARow + 1 : 0;
    if (position.exitReason === 'STOP') {
      this.lastStopOutAt[position.symbol] = position.closedAt ?? at;
    }
    return known;
  }

  reserve(entry: PendingEntry): void {
    this.pending.set(entry.signalId, entry);
  }

  release(signalId: string): boolean {
    return this.pending.delete(signalId);
  }

  hasOpenPositions(): boolean {
    return this.positions.size > 0;
  }

  onNews(score: NewsScore): void {
    if (score.impact !== 'HIGH') return;
    this.news.push({
      symbol: score.symbol,
      impact: score.impact,
      sentiment: score.sentiment,
      at: score.publishedAt,
    });
    if (this.news.length > MAX_NEWS_FLAGS) {
      this.news = this.news.slice(-MAX_NEWS_FLAGS);
    }
  }

  recentNews(symbol: string, now: Date, lookbackMinutes: number): NewsFlag[] {
    const from = now.getTime() - lookbackMinutes * MINUTE_MS;
    return this.news.filter(
      (item) => item.symbol === symbol && item.at.getTime() >= from,
    );
  }

  /** A copy of the account for the pure checks. */
  snapshot(): AccountState {
    return {
      capital: this.capital,
      availableMargin: this.availableMargin,
      realizedPnl: this.restoredPnl + this.reportedPnl - this.closedCharges,
      unrealizedPnl: this.unrealizedPnl,
      openPositions: [...this.positions.values()],
      pending: [...this.pending.values()],
      tradesToday: this.tradesToday,
      lossesInARow: this.lossesInARow,
      killSwitch: this.killSwitch,
      lastStopOutAt: { ...this.lastStopOutAt },
    };
  }

  toDailyState(
    tradeDate: string,
    kill: { reason: string; at: Date } | undefined,
  ): DailyState {
    return {
      tradeDate,
      startingCapital: this.capital,
      // Closed trades only: Execution reports a close before the new P&L, and
      // it reports an open trade's part again if that trade is recovered.
      realizedPnl: this.restoredPnl + this.closedPnl - this.closedCharges,
      tradesTaken: this.tradesToday,
      lossesInARow: this.lossesInARow,
      killSwitch: kill !== undefined,
      ...(kill ? { killReason: kill.reason, killAt: kill.at } : {}),
    };
  }
}
