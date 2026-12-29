import type { Announcement } from '../types/news';
import type { SwingAction, SymbolRename } from '../swing/types';
import type { DayBars } from '../swing/history';
import type { Fundamentals, Pick, PickResult, PicksRun } from './types';

/** Daily prices, shared with the swing commands. */
export interface PriceSource {
  /** Downloads what is missing and returns the newest session. */
  download(): Promise<string>;
  history(
    to: string,
    count: number,
  ): Promise<{ days: DayBars[]; etfs: Set<string> }>;
  actions(from: string, to: string): Promise<SwingAction[]>;
  renames(): Promise<SymbolRename[]>;
  /** Stocks on NSE's ASM or GSM list. */
  surveillance(date: string): Promise<Set<string>>;
}

/** A pick whose result is not known yet. */
export type OpenPick = { signalDate: string; tradeDate: string } & {
  [K in 'symbol' | 'kind' | 'side' | 'stopPct' | 'targetPct']: Pick[K];
};

export interface PicksStore {
  /** Replaces the list of that session, results excluded. */
  save(run: PicksRun, settings: unknown): Promise<void>;
  openPicks(): Promise<OpenPick[]>;
  saveResults(results: readonly PickResult[]): Promise<void>;
}

export interface PicksInputs {
  foList(): Promise<string[]>;
  announcements(since: Date): Promise<Announcement[]>;
  /** Undefined when no DalalOS key is set. Says itself what is missing. */
  fundamentals?: (symbol: string) => Promise<Fundamentals>;
}
