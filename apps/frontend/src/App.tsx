import { useEffect, useState } from 'react';
import { getCandles, type Candle, type Tick } from './api';
import { price, quantity, time } from './format';
import { useDashboard } from './useDashboard';

function Badge({ children, tone = 'neutral' }: { children: React.ReactNode; tone?: 'good' | 'warn' | 'neutral' }) {
  return <span className={`badge ${tone}`}><span aria-hidden="true" className="badge-dot" />{children}</span>;
}

function ObservedChart({ instrument }: { instrument: string }) {
  const [timeframe, setTimeframe] = useState<'5m' | '15m'>('5m');
  const [result, setResult] = useState<{ instrument: string; timeframe: string; candles: Candle[] } | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setResult(null);
    setError(false);
    const refresh = () => {
      void getCandles(instrument, timeframe, controller.signal).then((value) => {
        if (active) { setResult({ instrument, timeframe, candles: value }); setError(false); }
      }).catch(() => { if (active) setError(true); });
    };
    refresh();
    const timer = window.setInterval(refresh, 15_000);
    return () => { active = false; controller.abort(); window.clearInterval(timer); };
  }, [instrument, timeframe]);

  const candles = result?.instrument === instrument && result.timeframe === timeframe ? result.candles : null;
  const shown = candles?.slice(-78) ?? [];
  const high = Math.max(...shown.map((candle) => candle.high));
  const low = Math.min(...shown.map((candle) => candle.low));
  const range = high - low || 1;
  const y = (value: number) => 16 + (high - value) / range * 152;
  const step = 700 / Math.max(shown.length, 1);
  return <section className="panel chart-panel" aria-labelledby="chart-title">
    <div className="panel-heading">
      <div><div className="eyebrow">PRICE ACTION <span className="muted">/ OBSERVED TICKS</span></div>
        <h2 id="chart-title">{instrument.replace(/^[^:]+:/, '')} <span className="heading-subtle">intraday</span></h2></div>
      <div className="segmented" aria-label="Chart timeframe">
        {(['5m', '15m'] as const).map((value) => <button key={value} type="button" className={timeframe === value ? 'active' : ''} aria-pressed={timeframe === value} onClick={() => setTimeframe(value)}>{value}</button>)}
      </div>
    </div>
    <div className="chart-meta"><span>OBSERVED-TICK CANDLES</span><span>IST · INR</span></div>
    {error && <p className="inline-warning" role="status">Chart unavailable; retrying. Displayed data may be stale.</p>}
    {candles === null && !error && <div className="empty-chart">Loading observed candles…</div>}
    {candles !== null && shown.length === 0 && <div className="empty-chart">No observed candles for today’s session.</div>}
    {shown.length > 0 && <div className="chart-wrap">
      <svg viewBox="0 0 760 200" role="img" aria-label={`${timeframe} observed-tick candles for ${instrument}. Latest close ${price(shown[shown.length - 1].close)}.`}>
        {[16, 54, 92, 130, 168].map((line) => <line key={line} x1="0" x2="700" y1={line} y2={line} className="gridline" />)}
        {shown.map((candle, index) => {
          const x = step * index + step / 2;
          const up = candle.close >= candle.open;
          const top = y(Math.max(candle.open, candle.close));
          const bottom = y(Math.min(candle.open, candle.close));
          return <g key={candle.start} className={up ? 'candle-up' : 'candle-down'}>
            <line x1={x} x2={x} y1={y(candle.high)} y2={y(candle.low)} />
            <rect x={x - Math.min(step * 0.3, 5)} y={top} width={Math.min(step * 0.6, 10)} height={Math.max(bottom - top, 1)} />
          </g>;
        })}
        <text x="708" y="20">{price(high)}</text><text x="708" y="170">{price(low)}</text>
        <text x="0" y="195">{time(shown[0].start)}</text>
        <text x="700" y="195" textAnchor="end">{time(shown[shown.length - 1].start)}</text>
      </svg>
      <div className="chart-footer"><span>LAST CLOSE <strong>{price(shown[shown.length - 1].close)}</strong></span>
        <span>{shown[shown.length - 1].closed ? 'CLOSED*' : 'FORMING'}</span>
        <span>{shown.some((candle) => !candle.volumeComplete) ? 'INCOMPLETE VOLUME' : 'VOLUME OBSERVED'}</span></div>
    </div>}
    <p className="chart-note">Observed data may contain gaps; late ticks can change closed candles. Not trading-pipeline candles.</p>
  </section>;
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
            <ObservedChart key={`chart-${selected}`} instrument={selected} />
            <TickTape key={`tape-${selected}`} ticks={market.recent} instrument={selected} />
            <section className="panel decision"><div><div className="eyebrow">PIPELINE INSIGHT</div><h2>Decision context</h2><p>Rule evaluations, signals, risk decisions and order state are not available in this view yet.</p></div><Badge tone="warn">Unavailable</Badge></section>
          </> : <section className="panel selection-empty"><div className="empty-icon">⌁</div><h2>No instrument selected</h2><p>Start the collector to see its configured watchlist and select an instrument.</p></section>}
        </div>
      </div>
      <footer><span>MARKETDESK <span className="muted">/ PAPER OPERATIONS</span></span><span>Market data is not a trading recommendation. Live prices do not imply trading is enabled.</span></footer>
    </main>
  </div>;
}
