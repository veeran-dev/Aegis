import { useEffect, useState, type KeyboardEvent } from 'react';
import { getCandles, type Candle, type StockTimeline } from './api';
import { price, time } from './format';
import { MARKER_LEGEND, overlayPrices, placeMarkers, span, type PlacedMarker, type Timeframe } from './timeline';

const TOP = 16;
const BOTTOM = 168;
const LANE = 184;
const WIDTH = 700;

const istMinutes = (iso: string) => {
  const [h, m] = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false })
    .format(new Date(iso)).split(':').map(Number);
  return h * 60 + m;
};

function MarkerShape({ marker, x, y, up }: { marker: PlacedMarker; x: number; y: number; up: boolean }) {
  const kind = marker.kind;
  if (kind === 'signal' || kind === 'signal_rejected' || kind === 'entry') {
    const d = up ? `M${x - 5} ${y + 7} L${x} ${y - 2} L${x + 5} ${y + 7} Z` : `M${x - 5} ${y - 7} L${x} ${y + 2} L${x + 5} ${y - 7} Z`;
    return <path d={d} className={`mk mk-${kind}`} />;
  }
  if (kind === 'exit') return <rect x={x - 4} y={y - 4} width={8} height={8} className={`mk mk-exit tone-${marker.event.tone}`} />;
  if (kind === 'stop') return <line x1={x - 7} x2={x + 7} y1={y} y2={y} className="mk mk-stop" />;
  if (kind === 'news') return <rect x={x - 4} y={y - 4} width={8} height={8} transform={`rotate(45 ${x} ${y})`} className="mk mk-news" />;
  return <circle cx={x} cy={y} r={4.5} className={`mk mk-${kind}`} />;
}

export function ObservedChart({ instrument, timeline, selectedId, onSelect }: {
  instrument: string;
  /** Decisions to draw; leave out to show candles only (e.g. another day is selected). */
  timeline?: StockTimeline;
  selectedId?: string | null;
  onSelect?: (id: string | null) => void;
}) {
  const [timeframe, setTimeframe] = useState<Timeframe>('5m');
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
  const extra = overlayPrices(timeline);
  const high = Math.max(...shown.map((candle) => candle.high), ...extra);
  const low = Math.min(...shown.map((candle) => candle.low), ...extra);
  const range = high - low || 1;
  const y = (value: number) => TOP + (high - value) / range * (BOTTOM - TOP);
  const step = WIDTH / Math.max(shown.length, 1);
  const xOf = (index: number) => step * index + step / 2;

  const markers = timeline ? placeMarkers(timeline.events, shown, timeframe) : [];
  const lunch = shown.map((c, i) => [i, istMinutes(c.start)] as const).filter(([, m]) => m >= 720 && m < 780);
  const or = timeline?.overlays.openingRange;
  const orSpan = or ? span(or.from, new Date(new Date(or.to).getTime() - 1).toISOString(), shown, timeframe) : undefined;
  const legend = MARKER_LEGEND.filter(([kind]) => markers.some((m) => m.kind === kind));
  const activate = (id: string) => onSelect?.(selectedId === id ? null : id);
  const onKey = (id: string) => (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(id); }
  };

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
      <svg viewBox="0 0 760 212" role="img" aria-label={`${timeframe} observed-tick candles for ${instrument}. Latest close ${price(shown[shown.length - 1].close)}.${markers.length ? ` ${markers.length} decision markers.` : ''}`}>
        {[16, 54, 92, 130, 168].map((line) => <line key={line} x1="0" x2={WIDTH} y1={line} y2={line} className="gridline" />)}
        {lunch.length > 0 && <g className="lunch-band">
          <rect x={step * lunch[0][0]} y={TOP - 6} width={step * (lunch[lunch.length - 1][0] - lunch[0][0] + 1)} height={BOTTOM - TOP + 6} />
          <text x={step * lunch[0][0] + 4} y={TOP + 4}>LUNCH · NO BREAKOUTS</text>
        </g>}
        {or && orSpan && <g className="or-box">
          <rect x={step * orSpan[0]} y={y(or.high)} width={step * (orSpan[1] - orSpan[0] + 1)} height={Math.max(y(or.low) - y(or.high), 1)} />
          <text x={step * orSpan[0] + 3} y={y(or.low) + 11}>OPENING RANGE</text>
        </g>}
        {shown.map((candle, index) => {
          const x = xOf(index);
          const up = candle.close >= candle.open;
          const top = y(Math.max(candle.open, candle.close));
          const bottom = y(Math.min(candle.open, candle.close));
          return <g key={candle.start} className={up ? 'candle-up' : 'candle-down'}>
            <line x1={x} x2={x} y1={y(candle.high)} y2={y(candle.low)} />
            <rect x={x - Math.min(step * 0.3, 5)} y={top} width={Math.min(step * 0.6, 10)} height={Math.max(bottom - top, 1)} />
          </g>;
        })}
        {timeline?.overlays.positions.map((p, i) => {
          const s = span(p.from, p.to, shown, timeframe);
          if (!s) return null;
          const x1 = xOf(s[0]);
          const x2 = xOf(s[1]) + step / 2;
          return <g key={i} className="position-lines">
            <line className="pl-entry" x1={x1} x2={x2} y1={y(p.entry)} y2={y(p.entry)} />
            <line className="pl-stop" x1={x1} x2={x2} y1={y(p.stop)} y2={y(p.stop)} />
            <line className="pl-target" x1={x1} x2={x2} y1={y(p.t1)} y2={y(p.t1)} />
            <text x={x2 + 3} y={y(p.stop) + 3}>STOP</text><text x={x2 + 3} y={y(p.t1) + 3}>T1</text>
          </g>;
        })}
        {markers.map((m) => {
          const onPrice = m.event.price !== undefined && m.kind !== 'bias' && m.kind !== 'near_miss' && m.kind !== 'news';
          const x = xOf(m.index) + (onPrice ? 0 : m.slot * 9);
          const my = onPrice ? y(m.event.price as number) : LANE;
          const up = m.event.side === 'BUY' ? m.kind !== 'exit' : m.kind === 'exit';
          const selected = m.event.id === selectedId;
          return <g key={m.event.id} className={`marker ${selected ? 'selected' : ''}`} role="button" tabIndex={0}
            aria-label={`${time(m.event.at).slice(0, 5)} ${m.event.title}`} aria-pressed={selected}
            onClick={() => activate(m.event.id)} onKeyDown={onKey(m.event.id)}>
            <title>{`${time(m.event.at).slice(0, 5)} · ${m.event.title}`}</title>
            {selected && <circle cx={x} cy={my} r={9} className="mk-ring" />}
            <MarkerShape marker={m} x={x} y={my} up={up} />
          </g>;
        })}
        <text x="708" y="20">{price(high)}</text><text x="708" y="170">{price(low)}</text>
        <text x="0" y="206">{time(shown[0].start)}</text>
        <text x={WIDTH} y="206" textAnchor="end">{time(shown[shown.length - 1].start)}</text>
      </svg>
      {legend.length > 0 && <div className="marker-legend" aria-label="Marker legend">
        {legend.map(([kind, label]) => <span key={kind}><span className={`tl-marker marker-${kind}`} aria-hidden="true" />{label}</span>)}
      </div>}
      <div className="chart-footer"><span>LAST CLOSE <strong>{price(shown[shown.length - 1].close)}</strong></span>
        <span>{shown[shown.length - 1].closed ? 'CLOSED*' : 'FORMING'}</span>
        <span>{shown.some((candle) => !candle.volumeComplete) ? 'INCOMPLETE VOLUME' : 'VOLUME OBSERVED'}</span></div>
    </div>}
    <p className="chart-note">Observed data may contain gaps; late ticks can change closed candles. Not trading-pipeline candles.{timeline ? ' Markers come from the trading pipeline’s decisions.' : ''}</p>
  </section>;
}

