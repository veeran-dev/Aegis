// Shapes served by apps/backend/scripts/sim-server.ts.

export type SimStatus = 'starting' | 'running' | 'paused' | 'finished' | 'stopped' | 'error';

export interface RuleOverride {
  key: string;
  from: number;
  to: number;
}

export interface SimState {
  status: SimStatus;
  date: string;
  instruments: string[];
  simTime: string;
  ticksTotal: number;
  ticksFed: number;
  progress: number;
  speed: string;
  whatIf: RuleOverride[];
  error?: string;
}

export interface LogLine {
  seq: number;
  level: string;
  msg: string;
  simTime?: string;
  fields: Record<string, unknown>;
}

export interface NearMiss {
  time: string;
  symbol: string;
  stage: string;
  ruleId: string;
  detail: string;
}

export interface DecisionRow {
  time: string;
  symbol: string;
  outcome: 'SKIPPED' | 'SIGNAL';
  layer: number;
  regime: string;
  bias: string;
  reason: string;
  failed: string[];
}

export interface SignalRow {
  id: string;
  symbol: string;
  side: string;
  setup: string;
  entryType: string;
  entry: number;
  stopLoss: number;
  t1: number;
  t2: number;
  createdAt: string;
}

export interface RiskRow {
  signalId: string;
  symbol: string;
  approved: boolean;
  quantity: number;
  checks: Array<{ id: string; passed: boolean; detail: string }>;
}

export interface OrderRow {
  id: string;
  symbol: string;
  side: string;
  kind: string;
  orderType: string;
  quantity: number;
  status: string;
  price?: number;
  triggerPrice?: number;
  filledQty: number;
  avgPrice?: number;
  reason?: string;
  updatedAt: string;
}

export interface PositionRow {
  id: string;
  symbol: string;
  side: string;
  state: string;
  quantity: number;
  entryPrice: number;
  stopLoss: number;
  exitPrice?: number;
  exitReason?: string;
  realizedPnl: number;
}

export const FUNNEL_STAGES = [
  'candles5m',
  'evaluated',
  'passedGates',
  'regimeOk',
  'biasOk',
  'setupFired',
  'filtersOk',
  'signals',
  'riskApproved',
  'entryOrders',
  'filled',
  'closed',
] as const;
export type FunnelStage = (typeof FUNNEL_STAGES)[number];

export interface SimReport {
  funnel: Record<FunnelStage, number>;
  skipReasons: Record<string, number>;
  blockers: Record<string, Record<string, number>>;
  nearMisses: NearMiss[];
  decisions: DecisionRow[];
  signals: SignalRow[];
  riskDecisions: RiskRow[];
  orders: OrderRow[];
  positions: PositionRow[];
  realizedPnl: number;
  breaksAt: FunnelStage | null;
}

export interface SimOptions {
  days: Array<{ date: string; instruments: Array<{ symbol: string; ticks: number }> }>;
  speeds: string[];
  rules: Array<{ key: string; value: number }>;
}
