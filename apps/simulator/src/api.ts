import type { SimOptions, SimState } from './types';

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
  date: string;
  symbols: string[];
  speed: string;
  overrides: Record<string, number>;
}) => request<{ state: SimState }>('/sim/start', { method: 'POST', body: JSON.stringify(body) });

export const control = (action: 'pause' | 'resume' | 'step' | 'stop') =>
  request<{ state: SimState }>(`/sim/${action}`, { method: 'POST' });

export const setSpeed = (speed: string) =>
  request<{ state: SimState }>('/sim/speed', { method: 'POST', body: JSON.stringify({ speed }) });
