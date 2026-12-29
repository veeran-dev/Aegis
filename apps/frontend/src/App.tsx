import { useEffect, useState } from 'react';
import { type Tick } from './api';
import { DecisionPanel, useTimeline } from './DecisionPanel';
import { ObservedChart } from './ObservedChart';
import { istToday } from './timeline';
import { price, quantity, time } from './format';
import { PickTradesPanel } from './PickTradesPanel';
import { useDashboard } from './useDashboard';

function Badge({ children, tone = 'neutral' }: { children: React.ReactNode; tone?: 'good' | 'warn' | 'neutral' }) {
  return <span className={`badge ${tone}`}><span aria-hidden="true" className="badge-dot" />{children}</span>;
}

function TickTape({ ticks, instrument }: { ticks: Tick[]; instrument: string }) {
  const [pausedTicks, setPausedTicks] = useState<Tick[] | null>(null);
  useEffect(() => { setPausedTicks(null); }, [instrument]);
  const selected = (pausedTicks ?? ticks).filter((tick) => tick.instrument === instrument).slice().reverse();
  return <section className="panel tape" aria-labelledby="tape-title">
    <div className="panel-heading">
      <div><div className="eyebrow">MARKET DATA <span className="muted">/ RECENT ACTIVITY</span></div><h2 id="tape-title">Tick tape</h2></div>
      <button className="outline-button" type="button" onClick={() => setPausedTicks(pausedTicks ? null : ticks.slice())}>{pausedTicks ? 'Resume' : 'Pause'}</button>
    </div>
    <p className="tape-disclaimer">Recent stream only · up to 200 ticks across the watchlist. History and reconnect recovery are not available yet.</p>
    <div className="table-scroll tape-scroll"><table>
      <thead><tr><th>RECEIVED IST</th><th>EXCHANGE IST</th><th>PRICE</th><th>VOLUME</th><th>BID</th><th>ASK</th></tr></thead>
      <tbody>{selected.map((tick, index) => <tr key={`${tick.receivedAt}-${index}`}>
        <td>{time(tick.receivedAt)}</td><td>{time(tick.exchangeTimestamp)}</td><td className="strong">{price(tick.lastPrice)}</td>
        <td>{quantity(tick.quote?.volumeTraded)}</td><td>{price(tick.depth?.buy[0]?.price)}</td><td>{price(tick.depth?.sell[0]?.price)}</td>
      </tr>)}</tbody>
    </table>{selected.length === 0 && <p className="table-empty">Waiting for persisted ticks for this instrument.</p>}</div>
  </section>;
}

/** Chart, decisions and tick tape for one stock; the chart's markers and the timeline share one selection. */
function StockDetail({ instrument, ticks }: { instrument: string; ticks: Tick[] }) {
  const [date, setDate] = useState(istToday());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const state = useTimeline(instrument, date);
  // The chart shows today's candles, so it only carries today's decisions.
  const onChart = date === istToday() ? state.timeline : undefined;
  return <>
    <ObservedChart instrument={instrument} timeline={onChart} selectedId={selectedId} onSelect={setSelectedId} />
    <DecisionPanel symbol={instrument} date={date} onDateChange={(d) => { setDate(d); setSelectedId(null); }}
      state={state} selectedId={selectedId} onSelect={setSelectedId} />
    <TickTape ticks={ticks} instrument={instrument} />
  </>;
}

export function App() {
  const { status, health, statusError, healthError, connection, streamWarning, market, now } = useDashboard();
  const [selection, setSelection] = useState<string | null>(null);
  const watchlist = status?.watchlist ?? [];
  const selected = selection && watchlist.includes(selection) ? selection : watchlist[0];
  const current = selected ? market.quotes[selected] : undefined;
  const feed = market.feedStatus ?? status?.status ?? 'unknown';
  const freshness = selected ? (market.freshness[selected] ?? status?.freshness[selected] ?? 'unknown') : 'unknown';
  const runtime = healthError || !health ? 'Unknown' : !health.trading.enabled ? 'Disabled' : health.trading.running ? 'Running' : 'Not running';
  const mode = healthError || !health ? 'MODE UNKNOWN' : health.trading.mode.toUpperCase();
  const killSwitch = healthError || !health || !health.trading.running ? 'Unknown' : health.trading.killSwitch ? 'On' : 'Off';

  return <div className="app">
    <header className="topbar">
      <div className="brand"><div className="brand-mark" aria-hidden="true">⌁</div><div><div className="brand-name">MARKET<span>DESK</span></div><div className="brand-caption">TRADING OPERATIONS</div></div></div>
      <div className="top-status"><Badge tone={mode === 'PAPER' ? 'good' : 'warn'}>{mode}</Badge><div className="top-divider" /><div className="clock"><strong>{time(now)}</strong><span>MARKET TIME · IST</span></div></div>
    </header>
    <main>
      <nav className="page-nav" aria-label="Dashboard navigation">
        <a href="/" aria-current="page">Market Desk</a>
        <a href="http://127.0.0.1:3000/chart/index.html">Live Chart</a>
        <a href="http://127.0.0.1:3000/chart/dashboard.html">Trading Analytics</a>
        <a href="http://127.0.0.1:3000/chart/picks.html">Daily Picks</a>
      </nav>
      <div className="page-heading"><div><div className="eyebrow"><span className="live-dot" /> OPERATOR WORKSPACE <span className="muted">/ OVERVIEW</span></div><h1>Market overview<span className="heading-period">.</span></h1><p>A read-only view of your market data and trading runtime.</p></div>
        <div className="session-label">LOCAL SESSION <span>●</span> READ ONLY</div></div>
      <div className="status-strip">
        <div><span className="stat-label">COLLECTOR</span><Badge tone={feed === 'connected' ? 'good' : 'warn'}>{feed}</Badge></div>
        <div><span className="stat-label">TICK FRESHNESS</span><Badge tone={freshness === 'fresh' ? 'good' : 'warn'}>{freshness}</Badge></div>
        <div><span className="stat-label">TRADING RUNTIME</span><strong>{runtime}</strong></div>
        <div><span className="stat-label">KILL SWITCH</span><strong>{killSwitch}</strong></div>
        <div><span className="stat-label">DASHBOARD</span><Badge tone={connection === 'connected' ? 'good' : 'warn'}>{connection}</Badge></div>
      </div>
      {(statusError || healthError || streamWarning || status?.lastGap) && <div className="notice" role="status">
        <strong>Data quality notice</strong>
        {statusError && <span>Collector status unavailable; displayed status may be stale.</span>}
        {healthError && <span>Trading health unavailable.</span>}
        {streamWarning && <span>Stream interrupted or data dropped; this view cannot recover missed ticks.</span>}
        {status?.lastGap && <span>Collector gap detected at {time(status.lastGap.detectedAt)} IST{status.lastGap.recoveredAt ? `; feed recovered at ${time(status.lastGap.recoveredAt)} IST` : '; not yet recovered'}. Recovery does not fill the gap.</span>}
      </div>}
      <PickTradesPanel />
      <div className="workspace">
        <section className="panel watchlist" aria-labelledby="watchlist-title">
          <div className="panel-heading"><div><div className="eyebrow">MARKET UNIVERSE</div><h2 id="watchlist-title">Watchlist <span className="count">{watchlist.length}</span></h2></div><span className="small-label">CONFIGURED</span></div>
          <p className="subcopy">One configured list · last ticks observed by this dashboard.</p>
          {!status && <p className="table-empty">{statusError ? 'Watchlist unavailable.' : 'Loading watchlist…'}</p>}
          {status && watchlist.length === 0 && <p className="table-empty">No active watchlist. The collector populates it after startup.</p>}
          <div className="watchlist-items">{watchlist.map((instrument) => {
            const tick = market.quotes[instrument];
            const state = market.freshness[instrument] ?? status?.freshness[instrument] ?? 'unknown';
            const change = tick?.quote?.changePercent;
            return <button type="button" key={instrument} className={`instrument ${selected === instrument ? 'selected' : ''}`} onClick={() => setSelection(instrument)} aria-pressed={selected === instrument}>
              <span className="instrument-info"><strong>{instrument.replace(/^[^:]+:/, '')}</strong><small>{instrument === 'NSE:NIFTY 50' ? 'REGIME INDEX' : instrument.split(':')[0]} · {state.toUpperCase()}</small></span>
              <span className="instrument-value"><strong>{price(tick?.lastPrice)}</strong><small className={change == null ? '' : change >= 0 ? 'positive' : 'negative'}>{change == null ? 'Awaiting tick' : `${change > 0 ? '+' : ''}${change.toFixed(2)}%`}</small></span>
            </button>;
          })}</div>
          <div className="watchlist-foot"><span>●</span> Prices shown are persisted ticks received after this page connected.</div>
        </section>
        <div className="detail">
          {selected ? <>
            <div className="quote-bar panel"><div><div className="eyebrow">SELECTED INSTRUMENT</div><h2>{selected}</h2><span className="subcopy">Exchange {time(current?.exchangeTimestamp)} IST · received {time(current?.receivedAt)} IST</span></div>
              <div className="quote-number"><strong>{price(current?.lastPrice)}</strong><span>LAST PERSISTED PRICE</span></div>
              <div className="quote-mini"><span>BID / ASK</span><strong>{price(current?.depth?.buy[0]?.price)} / {price(current?.depth?.sell[0]?.price)}</strong><small>Spread {current?.depth?.buy[0] && current?.depth?.sell[0] ? price(current.depth.sell[0].price - current.depth.buy[0].price) : '—'}</small></div>
            </div>
            <StockDetail key={`detail-${selected}`} instrument={selected} ticks={market.recent} />
          </> : <section className="panel selection-empty"><div className="empty-icon">⌁</div><h2>No instrument selected</h2><p>Start the collector to see its configured watchlist and select an instrument.</p></section>}
        </div>
      </div>
      <footer><span>MARKETDESK <span className="muted">/ PAPER OPERATIONS</span></span><span>Market data is not a trading recommendation. Live prices do not imply trading is enabled.</span></footer>
    </main>
  </div>;
}
