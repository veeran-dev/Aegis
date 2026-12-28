import type { Clock } from '../clock/clock';
import { swingConfig } from '../config/swing';
import { swingRiskConfig } from '../config/swingRisk';
import type { FundamentalReport } from '../fundamental-analysis/fundamental.types';
import { BacktestStore } from '../swing/backtest';
import type { SwingSource, SwingStore } from '../swing/ports';
import { SwingService } from '../swing/service';
import type { PriceSource } from './ports';
import type { Fundamentals } from './types';

/**
 * NSE's daily prices through the swing download, with an in-memory account:
 * the swing paper account and its monthly lists are neither read nor changed.
 */
export function swingPrices(deps: {
  clock: Clock;
  source: SwingSource;
  store: SwingStore;
  sessions: number;
  progress?: (text: string) => void;
}): PriceSource {
  const { clock, source, store, sessions, progress } = deps;
  const service = new SwingService({
    clock,
    source,
    store: new BacktestStore(store),
    settings: {
      cfg: {
        ...swingConfig,
        // No account day is waiting, so the look-back starts at today.
        startDate: '9999-12-31' as typeof swingConfig.startDate,
        historySessions: sessions as typeof swingConfig.historySessions,
      },
      risk: swingRiskConfig,
    },
    progress,
  });
  return {
    download: () => service.download(),
    history: (to, count) => store.history(to, count),
    actions: (from, to) => store.actions(from, to),
    renames: () => source.renames(),
    surveillance: (date) => source.surveillance(date),
  };
}

export function toFundamentals(report: FundamentalReport): Fundamentals {
  const { value, unavailableReason, rules } = report.score;
  return {
    score: value,
    note: unavailableReason,
    facts: rules.map(({ name, value: v, passed }) => ({
      name,
      value: v,
      passed,
    })),
  };
}
