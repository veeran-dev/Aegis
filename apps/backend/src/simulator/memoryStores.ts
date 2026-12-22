import type { SnapshotStore } from '../indicators/snapshotStore';
import type { LevelsStore } from '../levels/levelsStore';
import type { DailyState, DailyStateStore } from '../risk-manager/ports';
import type { IndicatorSnapshot } from '../types/indicators';
import type { LevelsSnapshot } from '../types/levels';

/** Simulator stores: everything stays in memory, nothing reaches the DB. */
export class SimSnapshotStore implements SnapshotStore {
  readonly rows = new Map<string, IndicatorSnapshot>();

  async upsert(snapshots: readonly IndicatorSnapshot[]): Promise<void> {
    for (const s of snapshots) {
      this.rows.set(`${s.symbol}|${s.timeframe}|${s.ts.getTime()}`, s);
    }
  }
}

export class SimLevelsStore implements LevelsStore {
  readonly saved: LevelsSnapshot[] = [];

  async save(snapshot: LevelsSnapshot): Promise<void> {
    this.saved.push(snapshot);
  }
}

export class SimDailyStateStore implements DailyStateStore {
  private readonly rows = new Map<string, DailyState>();

  async load(tradeDate: string): Promise<DailyState | undefined> {
    return this.rows.get(tradeDate);
  }

  async save(state: DailyState): Promise<void> {
    const previous = this.rows.get(state.tradeDate);
    // Same rule as the SQL upsert: the kill switch can be turned on, never off.
    this.rows.set(state.tradeDate, {
      ...state,
      killSwitch: state.killSwitch || (previous?.killSwitch ?? false),
      killReason: previous?.killReason ?? state.killReason,
      killAt: previous?.killAt ?? state.killAt,
    });
  }
}
