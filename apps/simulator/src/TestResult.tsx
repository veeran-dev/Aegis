import { useState, type ReactNode } from 'react';
import { RunningTotalChart } from './RunningTotalChart';
import { periodOf, rupees } from './setups';
import type { CountRow, GroupRow, SetupAnalysis, TestSide, TestState } from './types';

const stock = (symbol: string) => symbol.replace('NSE:', '');
const price = (value: number | undefined) => (value === undefined ? '' : value.toFixed(2));
const signed = (value: number) => `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value).toFixed(2)}`;
const tone = (value: number) => (value > 0 ? 'num good-text' : value < 0 ? 'num bad-text' : 'num');
const none = (a: SetupAnalysis, value: string) => (a.totals.trades === 0 ? '–' : value);

const METRICS: Array<[string, (a: SetupAnalysis) => string, ((a: SetupAnalysis) => number)?]> = [
  ['Profit after charges', (a) => rupees(a.totals.netPnl), (a) => a.totals.netPnl],
  ['Net R (profit in units of risk)', (a) => signed(a.totals.totalR), (a) => a.totals.totalR],
  ['Average R per trade', (a) => none(a, signed(a.averageR))],
  ['Trades', (a) => String(a.totals.trades)],
  ['Won', (a) => none(a, `${Math.round((a.totals.wins / a.totals.trades) * 100)}%`)],
  ['Average win', (a) => (a.totals.wins === 0 ? '–' : rupees(a.averageWin))],
  ['Average loss', (a) => (a.totals.wins === a.totals.trades ? '–' : rupees(a.averageLoss))],
  ['Profit before charges', (a) => rupees(a.totals.grossPnl)],
  ['Charges', (a) => rupees(a.totals.charges)],
  ['Worst fall, day to day', (a) => rupees(a.totals.maxDrawdown)],
  ['Entry signals', (a) => String(a.totals.signals)],
  ['Rejected by risk checks', (a) => String(a.rejected.length)],
  ['Orders never filled', (a) => String(a.unfilled)],
];

function Table({ head, rows, empty }: { head: string[]; rows: ReactNode[]; empty: string }) {
  if (rows.length === 0) return <p className="table-empty">{empty}</p>;
  return (
    <div className="table-scroll short">
      <table>
        <thead>
          <tr>
            {head.map((h) => (
              <th key={h} className={h.startsWith('#') ? 'num' : ''}>
                {h.replace('#', '')}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{rows}</tbody>
      </table>
    </div>
  );
}

const Groups = ({ title, rows }: { title: string; rows: GroupRow[] }) => (
  <div>
    <h3>{title}</h3>
    <Table
      empty="No trades."
      head={['Name', '#Trades', '#Won', '#Net ₹']}
      rows={rows.map((g) => (
        <tr key={g.name}>
          <td className="strong">{g.name}</td>
          <td className="num">{g.trades}</td>
          <td className="num">{g.wins}</td>
          <td className={tone(g.netPnl)}>{rupees(g.netPnl)}</td>
        </tr>
      ))}
    />
  </div>
);

const Counts = ({ title, note, rows, empty }: { title: string; note: string; rows: CountRow[]; empty: string }) => (
  <div>
    <h3>{title}</h3>
    <p className="subcopy">{note}</p>
    <Table
      empty={empty}
      head={rows.some((r) => r.setup) ? ['Reason', 'Where', '#Times'] : ['Reason', '#Times']}
      rows={rows.map((r) => (
        <tr key={`${r.setup ?? ''}${r.label}`}>
          <td className="wrap strong">{r.label}</td>
          {r.setup && <td>{r.setup}</td>}
          <td className="num">{r.count}</td>
        </tr>
      ))}
    />
  </div>
);

function Details({ side }: { side: TestSide }) {
  const a = side.analysis;
  return (
    <>
      <h3>Trades</h3>
      <Table
        empty="No trades."
        head={[
          'Day',
          'In',
          'Out',
          'Stock',
          'Side',
          'Setup',
          '#Qty',
          '#Entry',
          '#Stop',
          '#Exit',
          'Why it closed',
          '#Charges',
          '#Net ₹',
          '#R',
        ]}
        rows={a.trades.map((t, i) => (
          <tr key={i}>
            <td>{t.date}</td>
            <td>{t.entryTime}</td>
            <td>{t.exitTime}</td>
            <td className="strong">{stock(t.symbol)}</td>
            <td>{t.side}</td>
            <td>{t.setupLabel}</td>
            <td className="num">{t.quantity}</td>
            <td className="num">{price(t.entry)}</td>
            <td className="num">{price(t.initialStop)}</td>
            <td className="num">{price(t.exit)}</td>
            <td>{t.exitReason}</td>
            <td className="num">{t.charges.toFixed(2)}</td>
            <td className={tone(t.netPnl)}>{signed(t.netPnl)}</td>
            <td className={tone(t.r)}>{signed(t.r)}</td>
          </tr>
        ))}
      />
      {a.trades.length > 0 && (
        <div className="three-col">
          <Groups title="By setup" rows={a.bySetup} />
          <Groups title="By how it closed" rows={a.byExit} />
          <Groups title="By stock" rows={a.bySymbol} />
        </div>
      )}
      <div className="two-col">
        <Counts
          title="Why signals were rejected"
          note="Risk checks from risk.ts. One signal can fail several."
          rows={a.rejectReasons}
          empty="No signal was rejected."
        />
        <Counts
          title="Rules that stopped entries most"
          note="Counted once per stock and 5-minute candle."
          rows={a.blockers}
          empty="No entry rule was checked."
        />
      </div>
      {a.rejected.length > 0 && (
        <>
          <h3>Rejected signals</h3>
          <Table
            empty=""
            head={['Day', 'Time', 'Stock', 'Side', 'Setup', '#Entry', '#Stop', 'Failed checks']}
            rows={a.rejected.map((r, i) => (
              <tr key={i}>
                <td>{r.date}</td>
                <td>{r.time}</td>
                <td className="strong">{stock(r.symbol)}</td>
                <td>{r.side}</td>
                <td>{r.setupLabel}</td>
                <td className="num">{price(r.entry)}</td>
                <td className="num">{price(r.stopLoss)}</td>
                <td className="wrap">{r.failed.join(' · ')}</td>
              </tr>
            ))}
          />
        </>
      )}
    </>
  );
}

export function TestResult({ test }: { test: TestState }) {
  const [shown, setShown] = useState<'setup' | 'against'>('setup');
  if (test.status === 'idle') {
    return (
      <section className="panel pad empty">
        <h2>Pick a day, change a setting, and press Run</h2>
        <p className="subcopy">
          The day is replayed through all of Aegis twice: once with your setup and once with the rules you compare with.
          You then see the trades, the profit after charges, and what stopped the rest. Nothing here changes your live
          rules, paper trading or database.
        </p>
      </section>
    );
  }
  if (test.status === 'error') {
    return (
      <section className="panel pad" role="alert">
        <h2>The test failed</h2>
        <p className="subcopy">{test.error}</p>
      </section>
    );
  }
  if (test.status === 'running') {
    const share = test.total === 0 ? 0 : test.done / test.total;
    return (
      <section className="panel pad" aria-live="polite">
        <h2>{test.date ? `Replaying ${test.date}, day ${test.done + 1} of ${test.total}` : 'Starting…'}</h2>
        <div
          className="progress"
          role="progressbar"
          aria-valuenow={Math.round(share * 100)}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div style={{ width: `${share * 100}%` }} />
        </div>
      </section>
    );
  }
  const { setup, against, days, symbols } = test;
  const side = shown === 'setup' ? setup : against;
  const unchanged = JSON.stringify(setup.applied) === JSON.stringify(against.applied);
  return (
    <>
      <section className="panel pad" aria-labelledby="result-title">
        <h2 id="result-title">
          {setup.name}: {setup.analysis.findings[0]}
        </h2>
        {test.status === 'stopped' && (
          <p className="notice">Stopped early. This covers only the {days.length} days that finished.</p>
        )}
        {unchanged && (
          <p className="notice">
            Both sides use the same rules, so the results are the same. Change a setting to compare.
          </p>
        )}
        <ul className="findings">
          {setup.analysis.findings.slice(1).map((f) => (
            <li key={f}>{f}</li>
          ))}
          {!unchanged && (
            <li>
              <strong>{against.name}:</strong> {against.analysis.findings[0]}
            </li>
          )}
        </ul>
        <p className="subcopy">
          {periodOf(days)} · {symbols.length} stock{symbols.length === 1 ? '' : 's'}
          {setup.applied.length > 0 &&
            ` · changed: ${setup.applied.map((w) => `${w.key} ${w.from} → ${w.to}`).join(', ')}`}
        </p>
        <div className="table-scroll">
          <table className="metrics">
            <thead>
              <tr>
                <th />
                <th className="num">{setup.name}</th>
                <th className="num">{against.name}</th>
              </tr>
            </thead>
            <tbody>
              {METRICS.map(([label, text, value]) => (
                <tr key={label}>
                  <td>{label}</td>
                  {[setup, against].map((s, i) => (
                    <td key={i} className={value ? `${tone(value(s.analysis))} strongest` : 'num strong'}>
                      {text(s.analysis)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {days.length > 1 && setup.analysis.totals.trades + against.analysis.totals.trades > 0 && (
        <section className="panel pad" aria-labelledby="total-title">
          <h2 id="total-title">Running total after charges</h2>
          <RunningTotalChart setup={setup} against={against} />
          <details className="group">
            <summary>Day by day</summary>
            <Table
              empty=""
              head={['Day', '#Trades', `#${setup.name} ₹`, `#${against.name} ₹ `]}
              rows={setup.analysis.days.map((d, i) => (
                <tr key={d.date}>
                  <td>{d.date}</td>
                  <td className="num">{d.trades}</td>
                  <td className={tone(d.netPnl)}>{signed(d.netPnl)}</td>
                  <td className={tone(against.analysis.days[i].netPnl)}>{signed(against.analysis.days[i].netPnl)}</td>
                </tr>
              ))}
            />
          </details>
        </section>
      )}
      <section className="panel pad" aria-labelledby="details-title">
        <div className="panel-heading">
          <h2 id="details-title">What happened</h2>
          <div className="segmented">
            {(['setup', 'against'] as const).map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={shown === s}
                className={shown === s ? 'active' : ''}
                onClick={() => setShown(s)}
              >
                {(s === 'setup' ? setup : against).name}
              </button>
            ))}
          </div>
        </div>
        <Details side={side} />
      </section>
    </>
  );
}
