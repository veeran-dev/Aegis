import type { SetupChoice, SimOptions, SimState, SourceName, TestState } from './types';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
  const body = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
  return body;
}

export const getOptions = () => request<SimOptions>('/sim/options');

export const startSim = (body: {
  source: SourceName;
  date: string;
  symbols: string[];
  speed: string;
  overrides: Record<string, number>;
}) => request<{ state: SimState }>('/sim/start', { method: 'POST', body: JSON.stringify(body) });

export const control = (action: 'pause' | 'resume' | 'step' | 'stop') =>
  request<{ state: SimState }>(`/sim/${action}`, { method: 'POST' });

export const setSpeed = (speed: string) =>
  request<{ state: SimState }>('/sim/speed', { method: 'POST', body: JSON.stringify({ speed }) });

export const startTest = (body: {
  source: SourceName;
  dates: string[];
  symbols: string[];
  setup: SetupChoice;
  against: SetupChoice;
}) => request<{ state: TestState }>('/sim/test', { method: 'POST', body: JSON.stringify(body) });

export const stopTest = () => request<{ state: TestState }>('/sim/test/stop', { method: 'POST' });
