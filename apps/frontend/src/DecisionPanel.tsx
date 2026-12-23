import { useEffect, useState } from 'react';
import { getTimeline, type StockTimeline, type TimelineEvent } from './api';
import { clockRange, FUNNEL, istToday } from './timeline';

export interface TimelineState {
  timeline?: StockTimeline;
  error: boolean;
  loading: boolean;
}

/** Loads one stock's timeline; refreshes every 30 s while showing today. */
export function useTimeline(symbol: string, date: string): TimelineState {
  const [state, setState] = useState<TimelineState>({ error: false, loading: true });
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setState({ error: false, loading: true });
    const refresh = () => {
      void getTimeline(symbol, date, controller.signal)
        .then((timeline) => { if (active) setState({ timeline, error: false, loading: false }); })
        .catch(() => { if (active) setState((s) => ({ ...s, error: true, loading: false })); });
    };
    refresh();
    const timer = date === istToday() ? window.setInterval(refresh, 30_000) : undefined;
    return () => { active = false; controller.abort(); if (timer) window.clearInterval(timer); };
  }, [symbol, date]);
  return state;
}

function Row({ event, selected, onSelect }: { event: TimelineEvent; selected: boolean; onSelect: (id: string | null) => void }) {
  const showDetails = selected || (event.kind !== 'checks' && event.kind !== 'regime' && event.kind !== 'bias');
  return <li id={`tl-${event.id}`}>
    <button type="button" className={`tl-row tone-${event.tone} ${selected ? 'selected' : ''}`} aria-pressed={selected}
      onClick={() => onSelect(selected ? null : event.id)}>
      <span className="tl-time">{clockRange(event)}</span>
      <span className="tl-body">
        <span className="tl-title">{event.title}{event.count && event.count > 1 ? <span className="tl-count"> ×{event.count}</span> : null}</span>
        {showDetails && event.details.length > 0 && <span className="tl-details">{event.details.map((d, i) => <span key={i}>{d}</span>)}</span>}
      </span>
      {event.marker && <span className={`tl-marker marker-${event.marker}`} aria-hidden="true" />}
    </button>
  </li>;
}

export function DecisionPanel({ symbol, date, onDateChange, state, selectedId, onSelect }: {
  symbol: string;
  date: string;
  onDateChange: (date: string) => void;
  state: TimelineState;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
}) {
  const { timeline, error, loading } = state;
  useEffect(() => {
    if (selectedId) document.getElementById(`tl-${selectedId}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [selectedId]);
  const isIndex = symbol === 'NSE:NIFTY 50';
  const traded = (timeline?.funnel.filled ?? 0) > 0;
  const stopIndex = timeline?.stoppedAt ? FUNNEL.findIndex(([, label]) => label === timeline.stoppedAt) : -1;

  return <section className="panel decision-panel" aria-labelledby="decision-title">
    <div className="panel-heading">
      <div><div className="eyebrow">PIPELINE INSIGHT <span className="muted">/ WHY AND WHEN</span></div>
        <h2 id="decision-title">Decision context</h2></div>
      <div className="tl-controls">
        {timeline && timeline.funnel.evaluated > 0 && (traded
          ? <span className="badge good"><span aria-hidden="true" className="badge-dot" />Traded</span>
          : timeline.stoppedAt && <span className="badge warn"><span aria-hidden="true" className="badge-dot" />Stopped at: {timeline.stoppedAt}</span>)}
        <label className="tl-date"><span className="sr-only">Day</span>
          <input type="date" value={date} max={istToday()} onChange={(e) => e.target.value && onDateChange(e.target.value)} />
        </label>
      </div>
    </div>

    {error && <p className="inline-warning" role="status">Decision timeline unavailable; retrying.</p>}
    {loading && !timeline && <p className="table-empty">Loading decisions…</p>}
    {isIndex && <p className="subcopy tl-note">NIFTY 50 sets the market regime; it is not traded, so it has no decisions of its own.</p>}

    {timeline && timeline.funnel.evaluated > 0 && <ol className="tl-funnel" aria-label="How far this stock got today">
      {FUNNEL.map(([key, label], i) => <li key={key} className={i === stopIndex ? 'stopped' : i > stopIndex && stopIndex >= 0 ? 'after' : ''}>
        <span>{label}</span><strong>{timeline.funnel[key] ?? 0}</strong>
      </li>)}
    </ol>}

    {timeline && timeline.events.length === 0 && !isIndex && <p className="table-empty">
      Nothing recorded for {symbol.replace(/^[^:]+:/, '')} on {date}. It may not have been picked, or the trading day had not started.
    </p>}

    {timeline && timeline.events.length > 0 && <ol className="tl-list">
      {timeline.events.map((event) => <Row key={event.id} event={event} selected={event.id === selectedId} onSelect={onSelect} />)}
    </ol>}

    {timeline && timeline.events.length > 0 && <p className="chart-note">
      Repeated identical checks are merged (×n); click a row for its latest values, or a chart marker to find its row. A near miss means the whole setup was checked and exactly one rule failed.
    </p>}
  </section>;
}
