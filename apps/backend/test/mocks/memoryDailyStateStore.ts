import type { DailyState, DailyStateStore } from '../../src/risk-manager/ports';

export class MemoryDailyStateStore implements DailyStateStore {
  readonly rows = new Map<string, DailyState>();
  failing = false;
  saves = 0;

  async load(tradeDate: string): Promise<DailyState | undefined> {
    return this.rows.get(tradeDate);
  }

  async save(state: DailyState): Promise<void> {
    if (this.failing) throw new Error('database unavailable');
    this.saves += 1;
    const previous = this.rows.get(state.tradeDate);
    // Mirrors the SQL upsert: the kill switch can be turned on, never off.
    this.rows.set(state.tradeDate, {
      ...state,
      killSwitch: state.killSwitch || (previous?.killSwitch ?? false),
      killReason: previous?.killReason ?? state.killReason,
      killAt: previous?.killAt ?? state.killAt,
    });
  }
}
