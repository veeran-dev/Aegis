import { useEffect, useState } from 'react';
import { getHealth, getStatus, streamSchema, type CollectorStatus, type Health, type StreamEvent } from './api';
import { applyEvents, emptyMarket, MAX_TICKS } from './market';

export function useDashboard() {
  const [status, setStatus] = useState<CollectorStatus | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [statusError, setStatusError] = useState(false);
  const [healthError, setHealthError] = useState(false);
  const [connection, setConnection] = useState<'connecting' | 'connected' | 'disconnected'>('connecting');
  const [streamWarning, setStreamWarning] = useState(false);
  const [market, setMarket] = useState(emptyMarket);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const refresh = () => {
      void getStatus(controller.signal).then((value) => {
        if (active) { setStatus(value); setStatusError(false); }
      }).catch(() => { if (active) setStatusError(true); });
      void getHealth(controller.signal).then((value) => {
        if (active) { setHealth(value); setHealthError(false); }
      }).catch(() => { if (active) setHealthError(true); });
    };
    refresh();
    const poll = window.setInterval(refresh, 10_000);
    const clock = window.setInterval(() => setNow(Date.now()), 1000);
    return () => { active = false; controller.abort(); window.clearInterval(poll); window.clearInterval(clock); };
  }, []);

  useEffect(() => {
    const source = new EventSource('/market-data/stream');
    let pending: StreamEvent[] = [];
    source.onopen = () => setConnection('connected');
    source.onerror = () => { setConnection('disconnected'); setStreamWarning(true); };
    source.onmessage = (message) => {
      try {
        const result = streamSchema.safeParse(JSON.parse(message.data));
        if (!result.success) { setStreamWarning(true); return; }
        pending.push(result.data);
        if (pending.length > MAX_TICKS) {
          pending = pending.slice(-MAX_TICKS);
          setStreamWarning(true);
        }
      } catch {
        setStreamWarning(true);
      }
    };
    const flush = window.setInterval(() => {
      if (pending.length === 0) return;
      const batch = pending;
      pending = [];
      setMarket((previous) => applyEvents(previous, batch));
    }, 500);
    return () => { source.close(); window.clearInterval(flush); };
  }, []);

  return { status, health, statusError, healthError, connection, streamWarning, market, now };
}
