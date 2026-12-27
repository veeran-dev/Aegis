import { FUNNEL_STAGES, type LogLine, type SimReport, type SimState, type TestState } from './types';

export const MAX_LOG_LINES = 5_000;

export interface SimView {
  state: SimState | null;
  report: SimReport | null;
  logs: LogLine[];
  connected: boolean;
  test: TestState;
}

export type SimAction =
  | { type: 'connected'; connected: boolean }
  | { type: 'reset' }
  | { type: 'test'; test: TestState }
  | { type: 'state'; state: SimState }
  | { type: 'report'; report: SimReport | null }
  | { type: 'logs'; lines: LogLine[] };

export const initialView: SimView = { state: null, report: null, logs: [], connected: false, test: { status: 'idle' } };

/** Applies one server-sent event. Log lines are de-duplicated by `seq` and capped. */
export function reduce(view: SimView, action: SimAction): SimView {
  switch (action.type) {
    case 'connected':
      return { ...view, connected: action.connected };
    case 'reset':
      return { ...view, report: null, logs: [] };
    case 'test':
      return { ...view, test: action.test };
    case 'state':
      return { ...view, state: action.state };
    case 'report':
      return { ...view, report: action.report };
    case 'logs': {
      const last = view.logs[view.logs.length - 1]?.seq ?? 0;
      // A smaller seq than what we hold means the server started a new run.
      const restart = action.lines.length > 0 && action.lines[0].seq <= 1 && last > 1;
      const base = restart ? [] : view.logs;
      const fresh = action.lines.filter((line) => restart || line.seq > last);
      if (fresh.length === 0) return view;
      const logs = [...base, ...fresh];
      return { ...view, logs: logs.length > MAX_LOG_LINES ? logs.slice(-MAX_LOG_LINES) : logs };
    }
  }
}

export interface LogFilter {
  levels: ReadonlySet<string>;
  text: string;
  symbol: string;
}

/** Log lines matching the level set, symbol and free text (message or fields). */
export function filterLogs(lines: readonly LogLine[], filter: LogFilter): LogLine[] {
  const text = filter.text.trim().toLowerCase();
  return lines.filter((line) => {
    if (!filter.levels.has(line.level)) return false;
    if (filter.symbol && line.fields.symbol !== filter.symbol) return false;
    if (!text) return true;
    return (
      line.msg.toLowerCase().includes(text) ||
      JSON.stringify(line.fields).toLowerCase().includes(text)
    );
  });
}

/** Human labels for the funnel stages. */
export const STAGE_LABELS: Record<(typeof FUNNEL_STAGES)[number], string> = {
  candles5m: '5m candles',
  evaluated: 'Evaluated',
  passedGates: 'Gates OK',
  regimeOk: 'Regime OK',
  biasOk: 'Bias OK',
  setupFired: 'Setup fired',
  filtersOk: 'Filters OK',
  signals: 'Signals',
  riskApproved: 'Risk approved',
  entryOrders: 'Entry orders',
  filled: 'Filled',
  closed: 'Closed',
};

/** Overrides that differ from the live rule values. */
export function changedOverrides(
  live: ReadonlyArray<{ key: string; value: number }>,
  edits: Readonly<Record<string, string>>,
): { overrides: Record<string, number>; invalid: string[] } {
  const overrides: Record<string, number> = {};
  const invalid: string[] = [];
  for (const rule of live) {
    const raw = edits[rule.key];
    if (raw === undefined || raw.trim() === '') continue;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0) invalid.push(rule.key);
    else if (value !== rule.value) overrides[rule.key] = value;
  }
  return { overrides, invalid };
}
