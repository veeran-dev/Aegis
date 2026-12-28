import { useEffect, useMemo, useRef, useState } from 'react';
import { startTest, stopTest } from './api';
import { TestResult } from './TestResult';
import {
  configFile,
  configName,
  CURRENT_RULES,
  daysBetween,
  draftOf,
  periodOf,
  readDraft,
  readList,
  rupees,
  stocksOf,
  writeList,
  type Draft,
  type PastRun,
} from './setups';
import type { SetupChoice, SimOptions, SourceName, TestState } from './types';

const SAVED = 'aegis-sim-setups';
const RUNS = 'aegis-sim-runs';
const KEEP_RUNS = 30;

const SWITCHES: Record<string, string> = {
  practice: 'Practice entries',
  scoring: 'Penalty scoring',
  orbLite: 'Simpler opening range breakout',
  orbTrendGate: 'Opening range breakout on trending range days',
  sidewaysAllSetups: 'All setups on sideways days',
  volByTimeOfDay: 'Compare volume with the same time of day',
};

const pct = (fraction: number) => `${Number((fraction * 100).toFixed(2))}%`;

function RiskLimits({ risk }: { risk: SimOptions['risk'] }) {
  const rows: Array<[string, string]> = [
    ['Capital', rupees(risk.capital)],
    ['Risk per trade', pct(risk.riskPerTradePct)],
    ['Largest position', `${pct(risk.maxPositionValuePct)} of capital`],
    ['Open positions', String(risk.maxOpenPositions)],
    ['Trades a day', String(risk.maxTradesPerDay)],
    ['Daily loss limit', pct(risk.dailyLossLimitPct)],
    ['Stop distance', `${pct(risk.minStopDistancePct)} to ${pct(risk.maxStopDistancePct)}`],
    ['Least reward for the risk', `${risk.minRewardRisk}×`],
    ['Highest charges', `${pct(risk.maxCostToRiskR)} of the risk`],
  ];
  return (
    <details className="group">
      <summary>Risk limits (fixed)</summary>
      <p className="subcopy">From risk.ts. Every test keeps them, so the result is what Aegis could really trade.</p>
      <dl className="limits">
        {rows.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

const SOURCE_NAMES: Record<SourceName, string> = {
  recorded: 'Recorded by Aegis',
  history: 'History in the database',
  candles: 'Candle files',
};
const NO_DAYS: Record<SourceName, string> = {
  recorded: 'No recorded days found. Aegis records a day while it runs in market hours.',
  history: 'No history found. Stop Aegis, then run npm run migrate and npm run history:download.',
  candles:
    'No candle files found. Put a candle file in apps/backend/data/sim-candles, or run npm run sim:download.',
};

export function SetupTest({
  options,
  test,
  onError,
}: {
  options: SimOptions;
  test: TestState;
  onError: (message: string | null) => void;
}) {
  const [source, setSource] = useState<SourceName>(
    (['recorded', 'history', 'candles'] as const).find((s) => options[s].days.length > 0) ?? 'recorded',
  );
  const available = options[source].days;
  const [from, setFrom] = useState(available[0]?.date ?? '');
  const [to, setTo] = useState(available[0]?.date ?? '');
  /** null = every stock with data. */
  const [picked, setPicked] = useState<string[] | null>(null);
  const [saved, setSaved] = useState(() => readList<SetupChoice>(SAVED));
  const [past, setPast] = useState(() => readList<PastRun>(RUNS));
  const [name, setName] = useState('My setup');
  const [draft, setDraft] = useState<Draft>({ experiments: [], edits: {} });
  const [againstName, setAgainstName] = useState(CURRENT_RULES.name);
  /** The setup of the test now running, to list it once it finishes. */
  const started = useRef<SetupChoice | null>(null);

  const running = test.status === 'running';
  const days = useMemo(() => daysBetween(available, from, to), [available, from, to]);
  const stocks = useMemo(() => stocksOf(days), [days]);
  const symbols = picked === null ? stocks : picked.filter((s) => stocks.includes(s));
  const { overrides, problems } = readDraft(options.settings, draft.edits);
  const choice: SetupChoice = {
    name: name.trim() || 'My setup',
    experiments: draft.experiments,
    overrides,
  };
  const changes = draft.experiments.length + Object.keys(overrides).length;
  const choices: SetupChoice[] = [CURRENT_RULES, ...options.configs, ...saved];
  const against = choices.find((c) => c.name === againstName) ?? CURRENT_RULES;

  const changeSource = (next: SourceName) => {
    const latest = options[next].days[0]?.date ?? '';
    setSource(next);
    setFrom(latest);
    setTo(latest);
    setPicked(null);
  };
  const lastDays = (count: number) => {
    setTo(available[0].date);
    setFrom(available[Math.min(count, available.length) - 1].date);
  };
  const load = (next: SetupChoice) => {
    setName(next.name === CURRENT_RULES.name ? 'My setup' : next.name);
    setDraft(draftOf(next));
  };
  const save = () => {
    const list = [...saved.filter((s) => s.name !== choice.name), choice];
    setSaved(list);
    writeList(SAVED, list);
  };
  const remove = () => {
    const list = saved.filter((s) => s.name !== choice.name);
    setSaved(list);
    writeList(SAVED, list);
  };
  const download = () => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([configFile(choice)], { type: 'application/json' }));
    link.download = `${configName(choice.name)}.json`;
    link.click();
    URL.revokeObjectURL(link.href);
  };
  const guarded = async (action: () => Promise<unknown>) => {
    try {
      onError(null);
      await action();
    } catch (error) {
      started.current = null;
      onError(error instanceof Error ? error.message : String(error));
    }
  };
  const run = () => {
    started.current = choice;
    void guarded(() => startTest({ source, dates: days.map((d) => d.date), symbols, setup: choice, against }));
  };

  useEffect(() => {
    if (test.status === 'running' || test.status === 'idle') return;
    const ran = started.current;
    started.current = null;
    if (!ran || test.status !== 'finished') return;
    const { totals } = test.setup.analysis;
    const entry: PastRun = {
      id: String(Date.now()),
      name: ran.name,
      choice: ran,
      period: periodOf(test.days),
      stocks: test.symbols.length,
      trades: totals.trades,
      netPnl: totals.netPnl,
      r: totals.totalR,
    };
    setPast((list) => {
      const next = [entry, ...list].slice(0, KEEP_RUNS);
      writeList(RUNS, next);
      return next;
    });
  }, [test]);

  const taken = choices.some((c) => c.name === choice.name && !saved.includes(c));
  const invalid = Object.keys(problems).length > 0;
  const blocked =
    days.length === 0
      ? 'Pick a day first.'
      : symbols.length === 0
      ? 'Pick at least one stock.'
      : invalid
      ? 'Correct the marked settings first.'
      : null;

  return (
    <div className="workspace test">
      <form
        className="side panel"
        onSubmit={(e) => {
          e.preventDefault();
          if (!running && !blocked) run();
        }}
      >
        <div className="scroll">
          <fieldset className="controls plain" disabled={running}>
            <h2>1. Days and stocks</h2>
            <div className="segmented wide">
              {(['recorded', 'history', 'candles'] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  aria-pressed={source === s}
                  className={source === s ? 'active' : ''}
                  onClick={() => changeSource(s)}
                >
                  {SOURCE_NAMES[s]} ({options[s].days.length})
                </button>
              ))}
            </div>
            {options[source].error && <p className="field-error">Could not read these days: {options[source].error}</p>}
            {available.length === 0 ? (
              <p className="subcopy">
                {NO_DAYS[source]}
              </p>
            ) : (
              <>
                <div className="pair">
                  <label className="field">
                    <span>From</span>
                    <select value={from} onChange={(e) => setFrom(e.target.value)}>
                      {available.map((d) => (
                        <option key={d.date}>{d.date}</option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    <span>To</span>
                    <select value={to} onChange={(e) => setTo(e.target.value)}>
                      {available.map((d) => (
                        <option key={d.date}>{d.date}</option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="quick">
                  {[1, 5, 20].map((n) => (
                    <button key={n} type="button" className="chip" onClick={() => lastDays(n)}>
                      {n === 1 ? 'Last day' : `Last ${n} days`}
                    </button>
                  ))}
                  <button type="button" className="chip" onClick={() => lastDays(available.length)}>
                    All {available.length} days
                  </button>
                </div>
                <details className="group">
                  <summary>
                    Stocks{' '}
                    <small>{picked === null ? `all ${stocks.length}` : `${symbols.length} of ${stocks.length}`}</small>
                  </summary>
                  <div className="quick">
                    <button type="button" className="link-button" onClick={() => setPicked(null)}>
                      Select all
                    </button>
                    <button type="button" className="link-button" onClick={() => setPicked([])}>
                      Clear
                    </button>
                  </div>
                  <div className="symbol-list">
                    {stocks.map((s) => (
                      <label key={s} className={symbols.includes(s) ? 'chip on' : 'chip'}>
                        <input
                          type="checkbox"
                          checked={symbols.includes(s)}
                          onChange={(e) =>
                            setPicked(e.target.checked ? [...symbols, s] : symbols.filter((x) => x !== s))
                          }
                        />
                        {s.replace('NSE:', '')}
                      </label>
                    ))}
                  </div>
                </details>
              </>
            )}

            <h2>2. Your setup</h2>
            <label className="field">
              <span>Start from</span>
              <select
                value=""
                onChange={(e) => {
                  const next = choices.find((c) => c.name === e.target.value);
                  if (next) load(next);
                }}
              >
                <option value="">Load a setup…</option>
                <option>{CURRENT_RULES.name}</option>
                <optgroup label="From configs/">
                  {options.configs.map((c) => (
                    <option key={c.name} title={c.description}>
                      {c.name}
                    </option>
                  ))}
                </optgroup>
                {saved.length > 0 && (
                  <optgroup label="Saved in this browser">
                    {saved.map((c) => (
                      <option key={c.name}>{c.name}</option>
                    ))}
                  </optgroup>
                )}
              </select>
            </label>
            <label className="field">
              <span>Name</span>
              <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
            </label>
            <div className="quick">
              <button type="button" className="link-button" disabled={taken || invalid} onClick={save}>
                Save
              </button>
              {saved.some((s) => s.name === choice.name) && (
                <button type="button" className="link-button" onClick={remove}>
                  Delete saved
                </button>
              )}
              <button type="button" className="link-button" disabled={invalid} onClick={download}>
                Download as config file
              </button>
              <button
                type="button"
                className="link-button"
                disabled={changes === 0 && !invalid}
                onClick={() => setDraft({ experiments: [], edits: {} })}
              >
                Clear all changes
              </button>
            </div>
            {taken && changes > 0 && <p className="subcopy">Give it a new name to save it in this browser.</p>}

            <details className="group" open>
              <summary>
                Switches{' '}
                {draft.experiments.length > 0 && <span className="whatif-tag">{draft.experiments.length} on</span>}
              </summary>
              {options.experiments.map((x) => (
                <label key={x.name} className="switch">
                  <input
                    type="checkbox"
                    checked={draft.experiments.includes(x.name)}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        experiments: e.target.checked
                          ? [...d.experiments, x.name]
                          : d.experiments.filter((n) => n !== x.name),
                      }))
                    }
                  />
                  <span>
                    {SWITCHES[x.name] ?? x.name}
                    <small>{x.description}</small>
                  </span>
                </label>
              ))}
            </details>
            {options.settings.map((group) => {
              const changed = group.settings.filter((s) => overrides[s.key] !== undefined).length;
              const off = group.needs !== undefined && !draft.experiments.includes(group.needs);
              return (
                <details
                  key={group.id}
                  className="group"
                  open={group.settings.some((s) => problems[s.key]) || undefined}
                >
                  <summary>
                    {group.title} {changed > 0 && <span className="whatif-tag">{changed} changed</span>}
                  </summary>
                  {off && (
                    <p className="field-error">
                      These do nothing until the switch “{SWITCHES[group.needs ?? ''] ?? group.needs}” is on.
                    </p>
                  )}
                  {group.note && <p className="subcopy">{group.note}</p>}
                  {group.settings.map((s) => (
                    <label
                      key={s.key}
                      className={overrides[s.key] !== undefined ? 'setting changed' : 'setting'}
                      title={s.key}
                    >
                      <span>
                        {s.label}
                        <small>
                          {problems[s.key] ? (
                            <b className="bad-text">{problems[s.key]}</b>
                          ) : (
                            `${s.help} Now ${s.value}.`
                          )}
                        </small>
                      </span>
                      <input
                        inputMode="decimal"
                        placeholder={String(s.value)}
                        value={draft.edits[s.key] ?? ''}
                        aria-invalid={problems[s.key] !== undefined}
                        onChange={(e) => setDraft((d) => ({ ...d, edits: { ...d.edits, [s.key]: e.target.value } }))}
                      />
                    </label>
                  ))}
                </details>
              );
            })}
            <RiskLimits risk={options.risk} />

            <h2>3. Compare with</h2>
            <label className="field">
              <select aria-label="Compare with" value={against.name} onChange={(e) => setAgainstName(e.target.value)}>
                {choices.map((c) => (
                  <option key={c.name}>{c.name}</option>
                ))}
              </select>
            </label>
          </fieldset>
        </div>
        <div className="run-bar">
          {running ? (
            <button type="button" className="outline-button danger" onClick={() => void guarded(stopTest)}>
              Stop
            </button>
          ) : (
            <button type="submit" className="primary-button" disabled={blocked !== null}>
              Run {days.length === 1 ? '1 day' : `${days.length} days`}
            </button>
          )}
          <span className="subcopy">
            {running
              ? 'Settings are locked while it runs.'
              : blocked ??
                `${changes === 0 ? 'No changes yet' : `${changes} change${changes === 1 ? '' : 's'}`} · ${
                  symbols.length
                } stock${symbols.length === 1 ? '' : 's'}`}
          </span>
        </div>
      </form>

      <div className="detail">
        <TestResult test={test} />
        {past.length > 0 && (
          <section className="panel pad" aria-labelledby="past-title">
            <div className="panel-heading">
              <h2 id="past-title">Earlier tests in this browser</h2>
              <button
                type="button"
                className="link-button"
                onClick={() => {
                  setPast([]);
                  writeList(RUNS, []);
                }}
              >
                Clear list
              </button>
            </div>
            <p className="subcopy">
              The more setups you try on the same days, the more likely the best one was just lucky. Check a winner on
              days you have not used yet.
            </p>
            <div className="table-scroll short">
              <table>
                <thead>
                  <tr>
                    <th>Setup</th>
                    <th>Days</th>
                    <th className="num">Stocks</th>
                    <th className="num">Trades</th>
                    <th className="num">Net ₹</th>
                    <th className="num">Net R</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {past.map((p) => (
                    <tr key={p.id}>
                      <td className="strong">{p.name}</td>
                      <td>{p.period}</td>
                      <td className="num">{p.stocks}</td>
                      <td className="num">{p.trades}</td>
                      <td className="num">{rupees(p.netPnl)}</td>
                      <td className="num">{p.r.toFixed(2)}</td>
                      <td>
                        <button type="button" className="link-button" disabled={running} onClick={() => load(p.choice)}>
                          Load setup
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
