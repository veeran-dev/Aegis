import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { control, getOptions, setSpeed, startSim } from './api';
import { changedOverrides, filterLogs, initialView, reduce, STAGE_LABELS, type SimAction } from './store';
import { SetupTest } from './SetupTest';
import {
  FUNNEL_STAGES,
  type LogLine,
  type SimOptions,
  type SimReport,
  type SimState,
  type SourceName,
  type TestState,
} from './types';

const LEVELS = ['debug', 'info', 'warn', 'error'] as const;
const INDEX = 'NSE:NIFTY 50';

function useSimStream(): [ReturnType<typeof reduce>, React.Dispatch<SimAction>] {
  const [view, dispatch] = useReducer(reduce, initialView);
  useEffect(() => {
    const source = new EventSource('/sim/stream');
    source.onopen = () => dispatch({ type: 'connected', connected: true });
    source.onerror = () => dispatch({ type: 'connected', connected: false });
    source.addEventListener('state', (e) =>
      dispatch({ type: 'state', state: JSON.parse((e as MessageEvent).data) as SimState }),
    );
    source.addEventListener('report', (e) =>
      dispatch({ type: 'report', report: JSON.parse((e as MessageEvent).data) as SimReport | null }),
    );
    source.addEventListener('logs', (e) =>
      dispatch({ type: 'logs', lines: JSON.parse((e as MessageEvent).data) as LogLine[] }),
    );
    source.addEventListener('test', (e) =>
      dispatch({ type: 'test', test: JSON.parse((e as MessageEvent).data) as TestState }),
    );
    source.addEventListener('reset', () => dispatch({ type: 'reset' }));
    return () => source.close();
  }, []);
  return [view, dispatch];
}

const hhmmss = (iso: string | undefined) => (iso ? iso.slice(11, 19) : '--:--:--');
const istTime = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour12: false });

function StatusBadge({ status }: { status: SimState['status'] | 'idle' }) {
  const tone = status === 'running' ? 'good' : status === 'paused' ? 'warn' : status === 'error' ? 'bad' : 'neutral';
  return (
    <span className={`badge ${tone}`}>
      <span aria-hidden="true" className="badge-dot" />
      {status}
    </span>
  );
}

function Controls({
  options,
  state,
  onError,
}: {
  options: SimOptions | null;
  state: SimState | null;
  onError: (message: string | null) => void;
}) {
  /** "source:date", because one date can be in both sources. */
  const [dayKey, setDayKey] = useState('');
  const [symbols, setSymbols] = useState<string[]>([]);
  const [speed, setSpeedValue] = useState('60x');
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [showRules, setShowRules] = useState(false);
  const days = useMemo(
    () =>
      (['recorded', 'candles'] as const).flatMap((source) =>
        (options?.[source].days ?? []).map((d) => ({ ...d, source, key: `${source}:${d.date}` })),
      ),
    [options],
  );
  const day = days.find((d) => d.key === dayKey);
  const stocks = day?.instruments.filter((i) => i.symbol !== INDEX) ?? [];
  const active = state?.status === 'running' || state?.status === 'paused' || state?.status === 'starting';
  const { overrides, invalid } = changedOverrides(options?.rules ?? [], edits);
  const whatIfCount = Object.keys(overrides).length;

  useEffect(() => {
    if (!dayKey && days[0]) setDayKey(days[0].key);
  }, [days, dayKey]);
  useEffect(() => setSymbols([]), [dayKey]);

  const run = async (fn: () => Promise<unknown>) => {
    try {
      onError(null);
      await fn();
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <section className="panel controls" aria-labelledby="controls-title">
      <div className="panel-heading">
        <div>
          <div className="eyebrow">RUN</div>
          <h2 id="controls-title">Watch one day</h2>
        </div>
      </div>
      <label className="field">
        <span>Date</span>
        <select value={dayKey} disabled={active} onChange={(e) => setDayKey(e.target.value)}>
          {days.map((d) => (
            <option key={d.key} value={d.key}>
              {d.date} ({d.source === 'recorded' ? 'recorded' : 'candles'}, {d.instruments.length} instruments)
            </option>
          ))}
        </select>
      </label>
      <fieldset className="field" disabled={active}>
        <legend>Stocks (NIFTY 50 is added for the regime)</legend>
        <div className="symbol-list">
          {stocks.map((s) => (
            <label key={s.symbol} className={symbols.includes(s.symbol) ? 'chip on' : 'chip'}>
              <input
                type="checkbox"
                checked={symbols.includes(s.symbol)}
                onChange={(e) =>
                  setSymbols((list) => (e.target.checked ? [...list, s.symbol] : list.filter((x) => x !== s.symbol)))
                }
              />
              {s.symbol.replace('NSE:', '')}
              <small>{Math.round(s.ticks / 1000)}k</small>
            </label>
          ))}
          {stocks.length === 0 && <span className="muted">No recorded stocks on this date.</span>}
        </div>
      </fieldset>
      <label className="field">
        <span>Speed</span>
        <div className="segmented">
          {options?.speeds.map((s) => (
            <button
              key={s}
              type="button"
              className={(state && active ? state.speed : speed) === s ? 'active' : ''}
              onClick={() => {
                setSpeedValue(s);
                if (active) void run(() => setSpeed(s));
              }}
            >
              {s}
            </button>
          ))}
        </div>
      </label>

      <div className="field">
        <button type="button" className="link-button" onClick={() => setShowRules((v) => !v)}>
          {showRules ? '▾' : '▸'} What-if rule overrides{' '}
          {whatIfCount > 0 && <span className="whatif-tag">{whatIfCount} changed</span>}
        </button>
        {showRules && (
          <div className="rules">
            <p className="subcopy">
              Changes apply to this simulation only. Live rules.ts and risk.ts are never touched; risk limits cannot be
              overridden.
            </p>
            <div className="rules-grid">
              {options?.rules.map((r) => (
                <label key={r.key} className={overrides[r.key] !== undefined ? 'rule changed' : 'rule'}>
                  <span title={r.key}>{r.key}</span>
                  <input
                    inputMode="decimal"
                    disabled={active}
                    placeholder={String(r.value)}
                    value={edits[r.key] ?? ''}
                    aria-invalid={invalid.includes(r.key)}
                    onChange={(e) => setEdits((all) => ({ ...all, [r.key]: e.target.value }))}
                  />
                </label>
              ))}
            </div>
            <button type="button" className="outline-button" disabled={active} onClick={() => setEdits({})}>
              Reset to live rules
            </button>
          </div>
        )}
      </div>

      <div className="button-row">
        {!active && (
          <button
            type="button"
            className="primary-button"
            disabled={!day || symbols.length === 0 || invalid.length > 0}
            onClick={() => {
              if (day)
                void run(() =>
                  startSim({ source: day.source as SourceName, date: day.date, symbols, speed, overrides }),
                );
            }}
          >
            {whatIfCount > 0 ? 'Start what-if run' : 'Start'}
          </button>
        )}
        {state?.status === 'running' && (
          <button type="button" className="outline-button" onClick={() => void run(() => control('pause'))}>
            Pause
          </button>
        )}
        {state?.status === 'paused' && (
          <>
            <button type="button" className="primary-button" onClick={() => void run(() => control('resume'))}>
              Resume
            </button>
            <button type="button" className="outline-button" onClick={() => void run(() => control('step'))}>
              Step 5m
            </button>
          </>
        )}
        {active && (
          <button type="button" className="outline-button danger" onClick={() => void run(() => control('stop'))}>
            Stop
          </button>
        )}
      </div>
    </section>
  );
}

function Funnel({ report }: { report: SimReport | null }) {
  if (!report) return null;
  const max = Math.max(1, report.funnel.candles5m);
  return (
    <section className="panel pad" aria-labelledby="funnel-title">
      <div className="eyebrow">PIPELINE FUNNEL</div>
      <h2 id="funnel-title">
        {report.breaksAt ? (
          <>
            Trades stop at <span className="bad-text">{STAGE_LABELS[report.breaksAt]}</span>
          </>
        ) : report.funnel.closed > 0 ? (
          'Trades went through'
        ) : (
          'Waiting for candles'
        )}
      </h2>
      <div className="funnel">
        {FUNNEL_STAGES.map((stage) => {
          const value = report.funnel[stage];
          return (
            <div key={stage} className={stage === report.breaksAt ? 'funnel-row break' : 'funnel-row'}>
              <span>{STAGE_LABELS[stage]}</span>
              <div className="bar">
                <div style={{ width: `${Math.max(value > 0 ? 2 : 0, (value / max) * 100)}%` }} />
              </div>
              <strong>{value}</strong>
            </div>
          );
        })}
      </div>
      <p className="subcopy">Realized P&amp;L: ₹{report.realizedPnl.toFixed(2)}</p>
    </section>
  );
}

function Blockers({ report }: { report: SimReport | null }) {
  if (!report) return null;
  const reasons = Object.entries(report.skipReasons).sort((a, b) => b[1] - a[1]);
  return (
    <section className="panel pad" aria-labelledby="blockers-title">
      <div className="eyebrow">WHY NO TRADE</div>
      <h2 id="blockers-title">Skip reasons and blocking rules</h2>
      <div className="two-col">
        <table>
          <thead>
            <tr>
              <th>SKIP REASON</th>
              <th>COUNT</th>
            </tr>
          </thead>
          <tbody>
            {reasons.map(([reason, count]) => (
              <tr key={reason}>
                <td className="wrap">{reason}</td>
                <td className="strong">{count}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <table>
          <thead>
            <tr>
              <th>SETUP</th>
              <th>RULE</th>
              <th>FAILED</th>
            </tr>
          </thead>
          <tbody>
            {Object.entries(report.blockers).flatMap(([setup, rules]) =>
              Object.entries(rules)
                .sort((a, b) => b[1] - a[1])
                .map(([rule, count]) => (
                  <tr key={`${setup}-${rule}`}>
                    <td>{setup}</td>
                    <td className="strong">{rule}</td>
                    <td>{count}</td>
                  </tr>
                )),
            )}
          </tbody>
        </table>
      </div>
      <h3>Near misses (exactly one rule failed)</h3>
      <div className="table-scroll short">
        <table>
          <thead>
            <tr>
              <th>TIME</th>
              <th>SYMBOL</th>
              <th>SETUP</th>
              <th>RULE</th>
              <th>DETAIL</th>
            </tr>
          </thead>
          <tbody>
            {report.nearMisses.map((m, i) => (
              <tr key={i}>
                <td>{m.time}</td>
                <td>{m.symbol.replace('NSE:', '')}</td>
                <td>{m.stage}</td>
                <td className="strong">{m.ruleId}</td>
                <td className="wrap">{m.detail}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {report.nearMisses.length === 0 && <p className="table-empty">No near misses yet.</p>}
      </div>
    </section>
  );
}

function Decisions({ report }: { report: SimReport | null }) {
  const [onlySetups, setOnlySetups] = useState(false);
  if (!report) return null;
  const rows = [...report.decisions].reverse().filter((d) => !onlySetups || d.layer >= 3);
  return (
    <section className="panel pad" aria-labelledby="decisions-title">
      <div className="panel-heading">
        <div>
          <div className="eyebrow">PER-CANDLE DECISIONS</div>
          <h2 id="decisions-title">Rule evaluations ({report.decisions.length})</h2>
        </div>
        <label className="check">
          <input type="checkbox" checked={onlySetups} onChange={(e) => setOnlySetups(e.target.checked)} /> reached
          setups only
        </label>
      </div>
      <div className="table-scroll tall">
        <table>
          <thead>
            <tr>
              <th>TIME</th>
              <th>SYMBOL</th>
              <th>LAYER</th>
              <th>REGIME</th>
              <th>BIAS</th>
              <th>OUTCOME</th>
              <th>FAILED RULES</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((d, i) => (
              <tr key={i} className={d.outcome === 'SIGNAL' ? 'signal-row' : ''}>
                <td>{d.time}</td>
                <td>{d.symbol.replace('NSE:', '')}</td>
                <td>L{d.layer}</td>
                <td>{d.regime}</td>
                <td>{d.bias}</td>
                <td className="strong">{d.outcome === 'SIGNAL' ? 'SIGNAL' : d.reason}</td>
                <td className="wrap failed">{d.failed.join(' · ')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Trading({ report }: { report: SimReport | null }) {
  if (!report) return null;
  return (
    <section className="panel pad" aria-labelledby="trading-title">
      <div className="eyebrow">SIGNALS → RISK → ORDERS → POSITIONS</div>
      <h2 id="trading-title">Trading activity</h2>
      <h3>Signals and risk decisions</h3>
      <div className="table-scroll short">
        <table>
          <thead>
            <tr>
              <th>TIME</th>
              <th>SYMBOL</th>
              <th>SIDE</th>
              <th>SETUP</th>
              <th>ENTRY</th>
              <th>STOP</th>
              <th>RISK</th>
              <th>QTY</th>
              <th>FAILED CHECKS</th>
            </tr>
          </thead>
          <tbody>
            {report.signals.map((s) => {
              const decision = report.riskDecisions.find((d) => d.signalId === s.id);
              return (
                <tr key={s.id}>
                  <td>{istTime(s.createdAt)}</td>
                  <td>{s.symbol.replace('NSE:', '')}</td>
                  <td>{s.side}</td>
                  <td>{s.setup}</td>
                  <td>{s.entry}</td>
                  <td>{s.stopLoss}</td>
                  <td className={decision?.approved ? 'good-text' : 'bad-text'}>
                    {decision ? (decision.approved ? 'APPROVED' : 'REJECTED') : '…'}
                  </td>
                  <td>{decision?.quantity ?? ''}</td>
                  <td className="wrap">
                    {decision?.checks
                      .filter((c) => !c.passed)
                      .map((c) => `${c.id}: ${c.detail}`)
                      .join(' · ')}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {report.signals.length === 0 && <p className="table-empty">No signals: see “Why no trade”.</p>}
      </div>
      <h3>Orders</h3>
      <div className="table-scroll short">
        <table>
          <thead>
            <tr>
              <th>SYMBOL</th>
              <th>KIND</th>
              <th>SIDE</th>
              <th>TYPE</th>
              <th>QTY</th>
              <th>PRICE</th>
              <th>TRIGGER</th>
              <th>STATUS</th>
              <th>FILLED</th>
            </tr>
          </thead>
          <tbody>
            {report.orders.map((o) => (
              <tr key={o.id}>
                <td>{o.symbol.replace('NSE:', '')}</td>
                <td>{o.kind}</td>
                <td>{o.side}</td>
                <td>{o.orderType}</td>
                <td>{o.quantity}</td>
                <td>{o.price ?? ''}</td>
                <td>{o.triggerPrice ?? ''}</td>
                <td className="strong">{o.status}</td>
                <td>
                  {o.filledQty}
                  {o.avgPrice !== undefined ? ` @ ${o.avgPrice}` : ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {report.orders.length === 0 && <p className="table-empty">No orders.</p>}
      </div>
      <h3>Positions</h3>
      <div className="table-scroll short">
        <table>
          <thead>
            <tr>
              <th>SYMBOL</th>
              <th>SIDE</th>
              <th>STATE</th>
              <th>QTY</th>
              <th>ENTRY</th>
              <th>STOP</th>
              <th>EXIT</th>
              <th>REASON</th>
              <th>P&amp;L</th>
            </tr>
          </thead>
          <tbody>
            {report.positions.map((p) => (
              <tr key={p.id}>
                <td>{p.symbol.replace('NSE:', '')}</td>
                <td>{p.side}</td>
                <td>{p.state}</td>
                <td>{p.quantity}</td>
                <td>{p.entryPrice}</td>
                <td>{p.stopLoss}</td>
                <td>{p.exitPrice ?? ''}</td>
                <td>{p.exitReason ?? ''}</td>
                <td className={p.realizedPnl >= 0 ? 'good-text' : 'bad-text'}>{p.realizedPnl.toFixed(2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {report.positions.length === 0 && <p className="table-empty">No positions.</p>}
      </div>
    </section>
  );
}

function LogPanel({ logs, symbols }: { logs: LogLine[]; symbols: string[] }) {
  const [levels, setLevels] = useState<Set<string>>(new Set(['info', 'warn', 'error']));
  const [text, setText] = useState('');
  const [symbol, setSymbol] = useState('');
  const [follow, setFollow] = useState(true);
  const [open, setOpen] = useState<number | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const shown = useMemo(() => filterLogs(logs, { levels, text, symbol }).slice(-1_500), [logs, levels, text, symbol]);

  useEffect(() => {
    if (follow && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [shown, follow]);

  return (
    <section className="panel pad" aria-labelledby="log-title">
      <div className="panel-heading">
        <div>
          <div className="eyebrow">LIVE LOG</div>
          <h2 id="log-title">Every step, data flow and decision</h2>
        </div>
        <a className="outline-button" href="/sim/log">
          Download log file
        </a>
      </div>
      <div className="log-filters">
        {LEVELS.map((level) => (
          <label key={level} className={`chip lvl-${level} ${levels.has(level) ? 'on' : ''}`}>
            <input
              type="checkbox"
              checked={levels.has(level)}
              onChange={(e) =>
                setLevels((set) => {
                  const next = new Set(set);
                  if (e.target.checked) next.add(level);
                  else next.delete(level);
                  return next;
                })
              }
            />
            {level}
          </label>
        ))}
        <select value={symbol} onChange={(e) => setSymbol(e.target.value)} aria-label="Symbol filter">
          <option value="">all symbols</option>
          {symbols.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <input
          className="search"
          placeholder="filter text (e.g. Risk, C3, Order)"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <label className="check">
          <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> follow
        </label>
      </div>
      <div className="log" ref={scroller} role="log" aria-live="off">
        {shown.map((line) => (
          <div
            key={line.seq}
            className={`log-line lvl-${line.level}`}
            onClick={() => setOpen(open === line.seq ? null : line.seq)}
          >
            <span className="t">{hhmmss(line.simTime)}</span>
            <span className="l">{line.level}</span>
            <span className="m">{line.msg}</span>
            {open === line.seq ? (
              <pre>{JSON.stringify(line.fields, null, 2)}</pre>
            ) : (
              <span className="f">{summarise(line.fields)}</span>
            )}
          </div>
        ))}
        {shown.length === 0 && <p className="table-empty">No log lines match.</p>}
      </div>
      <p className="subcopy">
        Showing {shown.length} of {logs.length} buffered lines; the file has everything at debug level. Click a line for
        all its fields.
      </p>
    </section>
  );
}

function summarise(fields: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const key of ['symbol', 'candle', 'outcomes', 'reason', 'failed', 'status', 'quantity']) {
    if (fields[key] !== undefined) {
      const value = typeof fields[key] === 'string' ? fields[key] : JSON.stringify(fields[key]);
      parts.push(`${key}=${String(value)}`);
    }
  }
  return parts.join(' ').slice(0, 220);
}

export function App() {
  const [view] = useSimStream();
  const [options, setOptions] = useState<SimOptions | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    getOptions()
      .then(setOptions)
      .catch((e: unknown) =>
        setError(
          `Simulator API unavailable (${
            e instanceof Error ? e.message : String(e)
          }). Run "npm run sim" in apps/backend.`,
        ),
      );
  }, []);
  const { state, report, logs, test } = view;
  const [tab, setTab] = useState<'test' | 'watch'>('test');

  return (
    <>
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">⟲</div>
          <div>
            <div className="brand-name">
              SIM<span>ULATOR</span>
            </div>
            <div className="brand-caption">REPLAY · IN MEMORY · NO BROKER · DB READ-ONLY</div>
          </div>
        </div>
        <nav className="segmented tabs" aria-label="Simulator mode">
          <button
            type="button"
            className={tab === 'test' ? 'active' : ''}
            aria-pressed={tab === 'test'}
            onClick={() => setTab('test')}
          >
            Test a setup
          </button>
          <button
            type="button"
            className={tab === 'watch' ? 'active' : ''}
            aria-pressed={tab === 'watch'}
            onClick={() => setTab('watch')}
          >
            Watch a day
          </button>
        </nav>
        <div className="top-status">
          {tab === 'watch' && (
            <>
              {state && state.whatIf.length > 0 && <span className="whatif-tag big">WHAT-IF</span>}
              <StatusBadge status={state?.status ?? 'idle'} />
              <div className="clock">
                <strong>{hhmmss(state?.simTime)}</strong>
                <span>{state ? `SIM TIME · ${state.date}` : 'SIM TIME'}</span>
              </div>
            </>
          )}
        </div>
      </header>
      <main>
        {error && (
          <p className="notice" role="alert">
            {error}
          </p>
        )}
        {!view.connected && !error && <p className="notice">Connecting to the simulator stream…</p>}
        <div hidden={tab !== 'test'}>{options && <SetupTest options={options} test={test} onError={setError} />}</div>
        <div hidden={tab !== 'watch'}>
          {state?.error && <p className="notice">Simulation failed: {state.error}</p>}
          {state && (
            <div className="progress" aria-label="Session progress">
              <div style={{ width: `${(state.progress * 100).toFixed(1)}%` }} />
              <span>
                {(state.progress * 100).toFixed(0)}% · {state.ticksFed.toLocaleString()} /{' '}
                {state.ticksTotal.toLocaleString()} ticks · {state.instruments.join(', ')} · speed {state.speed}
                {state.whatIf.length > 0 &&
                  ` · what-if: ${state.whatIf.map((w) => `${w.key} ${w.from}→${w.to}`).join(', ')}`}
              </span>
            </div>
          )}
          <div className="workspace">
            <div className="side">
              <Controls options={options} state={state} onError={setError} />
              <Funnel report={report} />
            </div>
            <div className="detail">
              <LogPanel logs={logs} symbols={state?.instruments ?? []} />
              <Blockers report={report} />
              <Trading report={report} />
              <Decisions report={report} />
            </div>
          </div>
        </div>
      </main>
    </>
  );
}
