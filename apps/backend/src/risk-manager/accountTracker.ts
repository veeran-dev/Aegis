import type { NewsScore } from '../types/news';
import type { Position } from '../types/order';
import type { AccountState } from '../types/risk';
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
  private readonly pending = new Map<
    string,
    { symbol: string; expiresAt: Date }
  >();
  private readonly lastStopOutAt: Record<string, Date> = {};
  private news: NewsFlag[] = [];
  private realizedPnl = 0;
  private unrealizedPnl = 0;
  private tradesToday = 0;
  private lossesInARow = 0;
  private availableMargin = 0;
  private killSwitch = false;

  constructor(private readonly capital: number) {}

  /** Re-applies the persisted part of the day after a restart. */
  restore(state: DailyState): void {
    this.realizedPnl = state.realizedPnl;
    this.tradesToday = state.tradesTaken;
    this.lossesInARow = state.lossesInARow;
    this.killSwitch = state.killSwitch;
  }

  setKillSwitch(on: boolean): void {
    this.killSwitch = on;
  }

  setMargin(available: number): void {
    this.availableMargin = available;
  }

  onPnl(realized: number, unrealized: number): void {
    this.realizedPnl = realized;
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

  /** Returns true if the closed position was one we were tracking. */
  onPositionClosed(position: Position, at: Date): boolean {
    const known = this.positions.delete(position.id);
    this.lossesInARow = position.realizedPnl < 0 ? this.lossesInARow + 1 : 0;
    if (position.exitReason === 'STOP') {
      this.lastStopOutAt[position.symbol] = position.closedAt ?? at;
    }
    return known;
  }

  reserve(signalId: string, symbol: string, expiresAt: Date): void {
    this.pending.set(signalId, { symbol, expiresAt });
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
      realizedPnl: this.realizedPnl,
      unrealizedPnl: this.unrealizedPnl,
      openPositions: [...this.positions.values()],
      pending: [...this.pending.entries()].map(([signalId, entry]) => ({
        signalId,
        symbol: entry.symbol,
        expiresAt: entry.expiresAt,
      })),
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
      realizedPnl: this.realizedPnl,
      tradesTaken: this.tradesToday,
      lossesInARow: this.lossesInARow,
      killSwitch: kill !== undefined,
      ...(kill ? { killReason: kill.reason, killAt: kill.at } : {}),
    };
  }
}
