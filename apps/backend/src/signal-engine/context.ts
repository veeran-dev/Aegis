import type { Regime, Side } from '../types/core';
import type { IndicatorSnapshot } from '../types/indicators';
import type { LevelsSnapshot } from '../types/levels';
import type { Bias, EntryType, RuleResult, SetupName } from '../types/signal';

export interface Allowed {
  long: boolean;
  short: boolean;
  /** When set, only these setups may fire (SIDEWAYS regime). */
  onlySetups?: readonly SetupName[];
  sizeMultiplier: number;
}

/** Everything a rule may look at. Rules receive only this; they do no I/O. */
export interface StockContext {
  symbol: string;
  /** End of the evaluated 5m candle. */
  now: Date;
  /** The 5m candle that just closed. */
  candle: IndicatorSnapshot;
  /** Today's closed 5m snapshots, oldest first, ending with `candle`. */
  window: readonly IndicatorSnapshot[];
  levels: LevelsSnapshot;
  tickSize: number;
  /** Effective news score in [-1, 1]. */
  newsScore: number;
  bias: Bias;
  regime: Regime;
  allowed: Allowed;
}

/** A setup that fired, before stop, targets and filters. */
export interface SetupCandidate {
  setup: SetupName;
  side: Side;
  entryType: EntryType;
  entry: number;
  structureStop: number;
  /** Overrides the default stop buffer (setup B uses 0.5 x ATR5). */
  stopBuffer?: number;
  validCandles: number;
}

export interface SetupEvaluation {
  setup: SetupName;
  /** False when the setup does not apply now (time window, day type, ...). */
  eligible: boolean;
  results: RuleResult[];
  candidate?: SetupCandidate;
}
