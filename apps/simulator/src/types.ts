// Shapes served by apps/backend/scripts/sim-server.ts.

export type SimStatus = 'starting' | 'running' | 'paused' | 'finished' | 'stopped' | 'error';

export interface RuleOverride {
  key: string;
  from: number | string;
  to: number | string;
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

export type SourceName = 'recorded' | 'history' | 'candles';

export interface DayOption {
  date: string;
  instruments: Array<{ symbol: string; ticks: number }>;
}

export interface Setting {
  key: string;
  value: number;
  label: string;
  help: string;
  min: number;
  max: number;
  whole: boolean;
}

export interface SettingGroup {
  id: string;
  title: string;
  /** The switch these settings depend on. */
  needs?: string;
  note?: string;
  settings: Setting[];
}

/** Rule changes on top of the current rules; empty means the current rules. */
export interface SetupChoice {
  name: string;
  experiments: string[];
  overrides: Record<string, number>;
}

export interface SimOptions {
  /** Newest day first. */
  recorded: { days: DayOption[]; error?: string };
  history: { days: DayOption[]; error?: string };
  candles: { days: DayOption[]; error?: string };
  speeds: string[];
  rules: Array<{ key: string; value: number }>;
  settings: SettingGroup[];
  experiments: Array<{ name: string; description: string }>;
  configs: Array<SetupChoice & { description: string }>;
  risk: {
    capital: number;
    riskPerTradePct: number;
    maxPositionValuePct: number;
    maxOpenPositions: number;
    maxTradesPerDay: number;
    dailyLossLimitPct: number;
    minStopDistancePct: number;
    maxStopDistancePct: number;
    minRewardRisk: number;
    maxCostToRiskR: number;
  };
}

export interface RunTotals {
  days: number;
  signals: number;
  approved: number;
  trades: number;
  wins: number;
  grossPnl: number;
  charges: number;
  netPnl: number;
  totalR: number;
  maxDrawdown: number;
}

export interface TradeRow {
  date: string;
  symbol: string;
  side: string;
  setupLabel: string;
  quantity: number;
  entry: number;
  exit?: number;
  exitReason?: string;
  entryTime?: string;
  exitTime?: string;
  initialStop?: number;
  grossPnl: number;
  charges: number;
  netPnl: number;
  r: number;
}

export interface RejectedRow {
  date: string;
  time: string;
  symbol: string;
  side: string;
  setupLabel: string;
  entry: number;
  stopLoss: number;
  failed: string[];
}

export interface GroupRow {
  name: string;
  trades: number;
  wins: number;
  netPnl: number;
  r: number;
}

export interface CountRow {
  label: string;
  setup?: string;
  count: number;
}

export interface SetupAnalysis {
  totals: RunTotals;
  averageR: number;
  averageWin: number;
  averageLoss: number;
  unfilled: number;
  days: Array<{ date: string; trades: number; netPnl: number }>;
  trades: TradeRow[];
  bySetup: GroupRow[];
  bySymbol: GroupRow[];
  byExit: GroupRow[];
  rejected: RejectedRow[];
  rejectReasons: CountRow[];
  blockers: CountRow[];
  findings: string[];
}

export interface TestSide {
  name: string;
  applied: RuleOverride[];
  analysis: SetupAnalysis;
}

export type TestState =
  | { status: 'idle' }
  | { status: 'running'; date?: string; done: number; total: number }
  | { status: 'finished' | 'stopped'; days: string[]; symbols: string[]; setup: TestSide; against: TestSide }
  | { status: 'error'; error: string };
