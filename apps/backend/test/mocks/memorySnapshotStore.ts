import type { SnapshotStore } from '../../src/indicators/snapshotStore';
import type { IndicatorSnapshot } from '../../src/types/indicators';

export class MemorySnapshotStore implements SnapshotStore {
  readonly rows = new Map<string, IndicatorSnapshot>();
  failing = false;

  async upsert(snapshots: readonly IndicatorSnapshot[]): Promise<void> {
    if (this.failing) throw new Error('store unavailable');
    for (const s of snapshots) {
      this.rows.set(`${s.symbol}|${s.timeframe}|${s.ts.getTime()}`, s);
    }
  }
}
