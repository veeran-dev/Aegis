import type { Pool } from 'pg';
import type { TradingMode } from '../types/core';
import type { ScanStage } from '../types/scanner';

export interface SavedSelection {
  stage: ScanStage;
  selected: string[];
}

/** Today's saved picks, so a restart resumes the same stocks. */
export interface SelectionStore {
  load(tradeDate: string): Promise<SavedSelection | undefined>;
}

/** Reads the `watchlist` table written by the DomainWriter. */
export class PgSelectionStore implements SelectionStore {
  constructor(
    private readonly pool: Pick<Pool, 'query'>,
    private readonly mode: TradingMode,
  ) {}

  async load(tradeDate: string): Promise<SavedSelection | undefined> {
    const { rows } = await this.pool.query<{
      stage: string;
      symbol: string;
      selected: boolean;
      rank: number | null;
    }>(
      `SELECT stage, symbol, selected, rank FROM watchlist
        WHERE trade_date = $1 AND mode = $2`,
      [tradeDate, this.mode],
    );
    return toSaved(rows);
  }
}

/** In-memory store for tests and replay. */
export class MemorySelectionStore implements SelectionStore {
  readonly saved = new Map<string, SavedSelection>();

  async load(tradeDate: string): Promise<SavedSelection | undefined> {
    return this.saved.get(tradeDate);
  }
}

function toSaved(
  rows: ReadonlyArray<{
    stage: string;
    symbol: string;
    selected: boolean;
    rank: number | null;
  }>,
): SavedSelection | undefined {
  if (rows.length === 0) return undefined;
  const stage: ScanStage = rows.some((r) => r.stage === 'PRE_OPEN')
    ? 'PRE_OPEN'
    : 'PRE_MARKET';
  const selected = rows
    .filter((r) => r.selected)
    .sort(
      (a, b) =>
        (a.rank ?? 0) - (b.rank ?? 0) || a.symbol.localeCompare(b.symbol),
    )
    .map((r) => r.symbol);
  return { stage, selected };
}
