import type { WatchlistSelection } from '../types/scanner';
import type { Candle, CandleRepaired } from '../types/candle';
import type { AlertLevel, FeedState, Regime } from '../types/core';
import type { IndicatorSnapshot } from '../types/indicators';
import type { RegimeDiagnostics } from '../types/market-regime';
import type { LevelsSnapshot } from '../types/levels';
import type { MorningPlanReady } from '../types/plan';
import type { NewsScore } from '../types/news';
import type { Order, Position } from '../types/order';
import type { KillSwitchTripped, PnlUpdate, RiskVerdict } from '../types/risk';
import type { RuleEvaluation, Signal, SignalExpired } from '../types/signal';
import type { NormalizedTick } from '../types/tick';

export interface FeedHealthEvent {
  state: FeedState;
  staleSymbols: string[];
}

export interface RegimeUpdate {
  regime: Regime;
  at: Date;
  /** Additive, observe-only market context. */
  diagnostics?: RegimeDiagnostics;
}

export interface SystemAlert {
  level: AlertLevel;
  message: string;
}

/**
 * Event catalogue. Add a new event here (and its payload type under
 * `src/types`) before touching producers or consumers.
 */
export interface BusEvents {
  tick: NormalizedTick;
  'candle.closed': Candle;
  'candle.repaired': CandleRepaired;
  'feed.health': FeedHealthEvent;
  'levels.ready': LevelsSnapshot[];
  'levels.updated': LevelsSnapshot[];
  'indicators.updated': IndicatorSnapshot;
  'news.scored': NewsScore;
  'regime.updated': RegimeUpdate;
  'rule.evaluated': RuleEvaluation;
  'signal.created': Signal;
  'signal.expired': SignalExpired;
  'risk.approved': RiskVerdict;
  'risk.rejected': RiskVerdict;
  'killswitch.tripped': KillSwitchTripped;
  'order.updated': Order;
  'position.opened': Position;
  'position.updated': Position;
  'position.closed': Position;
  'pnl.updated': PnlUpdate;
  'system.alert': SystemAlert;
  'watchlist.selected': WatchlistSelection;
  'plan.ready': MorningPlanReady;
}

export type BusEventType = keyof BusEvents;
