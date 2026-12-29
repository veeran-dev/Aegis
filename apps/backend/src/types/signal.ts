import type { Regime, Side } from './core';

export type SetupName =
  | 'ORB'
  | 'LEVEL_BREAKOUT'
  | 'VWAP_PULLBACK'
  /** Prepared before the open (rules.ts `morningPlan`). */
  | 'MORNING_PLAN'
  /** Paper trades of the daily picks (src/pick-trades), never on the bus. */
  | 'DAILY_PICK'
  /** Practice mode only (paper). */
  | 'PRACTICE_GAP'
  | 'PRACTICE_ORB';
export type EntryType = 'STOP' | 'LIMIT';
export type Bias = 'LONG' | 'SHORT' | 'NONE';
export type RuleLayer = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export interface RuleResult {
  /** Rule ID from the rule set, e.g. "G4", "C3", "F1". */
  id: string;
  passed: boolean;
  required: boolean;
  /** Penalty points (scoring): set on failed scored rules and on SCORE rows. */
  penalty?: number;
  detail: string;
}

export interface RuleEvaluation {
  symbol: string;
  ts: Date;
  layer: RuleLayer;
  /** Undefined when the Nifty regime was not available. */
  regime?: Regime;
  bias: Bias;
  setupTried: string[];
  results: RuleResult[];
  outcome: 'SKIPPED' | 'SIGNAL';
  reason?: string;
}

export interface Signal {
  id: string;
  symbol: string;
  side: Side;
  setup: SetupName;
  entryType: EntryType;
  entry: number;
  stopLoss: number;
  riskPerShare: number;
  t1: number;
  t2: number;
  /** e.g. 0.5 in a SIDEWAYS regime. */
  sizeMultiplier: number;
  /** Entry order expiry. */
  validUntil: Date;
  newsScore: number;
  regime: Regime;
  rules: RuleResult[];
  rulesVersion: string;
  createdAt: Date;
}

export interface SignalExpired {
  signalId: string;
  reason: string;
}
