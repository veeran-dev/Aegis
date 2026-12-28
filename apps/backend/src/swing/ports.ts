import type { DayBars } from './history';
import type {
  AccountState,
  ClosedTrade,
  DailyFile,
  Plan,
  Ranking,
  SwingAction,
  SymbolRename,
} from './types';

/** Where NSE's files come from. */
export interface SwingSource {
  /** Undefined when NSE has no file for that date. */
  daily(date: string): Promise<DailyFile | undefined>;
  renames(): Promise<SymbolRename[]>;
  /** Shares on the ASM or GSM list on `date`, without the "NSE:" prefix. */
  surveillance(date: string): Promise<Set<string>>;
}

export interface ShareNote {
  symbol: string;
  rank: number;
  score: number;
  strength: number;
  close: number;
  /** On NSE's ASM or GSM list. */
  surveillance: boolean;
}

export interface MonthList {
  ranking: Ranking;
  shares: ShareNote[];
  plan: Plan;
}

export interface DayRecord {
  state: AccountState;
  marketClose?: number;
  notes: string[];
  closed: ClosedTrade[];
  /** Set when the day ended with a monthly ranking. */
  list?: MonthList;
}

export interface SwingStore {
  /** Dates already loaded, and whether NSE traded on them. */
  sessions(from: string, to: string): Promise<Map<string, boolean>>;
  saveDaily(file: DailyFile): Promise<void>;
  saveClosed(date: string): Promise<void>;
  /** The newest `count` sessions up to `to`, oldest first. */
  history(
    to: string,
    count: number,
  ): Promise<{ days: DayBars[]; etfs: Set<string> }>;
  day(date: string): Promise<DayBars>;
  actions(from: string, to: string): Promise<SwingAction[]>;
  latestState(): Promise<AccountState | undefined>;
  /** Writes one day in one transaction. A stored day is never rewritten. */
  saveDay(record: DayRecord): Promise<void>;
  /** Replaces the plan or the pause of the newest day. */
  updateLatest(state: AccountState, list?: MonthList): Promise<void>;
}
