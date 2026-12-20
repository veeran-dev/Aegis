import type { StreamEvent, Tick } from './api';

export const MAX_TICKS = 200;

export interface MarketState {
  quotes: Record<string, Tick>;
  recent: Tick[];
  freshness: Record<string, string>;
  feedStatus: string | null;
}

export const emptyMarket: MarketState = { quotes: {}, recent: [], freshness: {}, feedStatus: null };

export function applyEvents(state: MarketState, events: StreamEvent[]): MarketState {
  const quotes = { ...state.quotes };
  const freshness = { ...state.freshness };
  let feedStatus = state.feedStatus;
  const recent = [...state.recent];
  for (const event of events) {
    if (event.type === 'tick') {
      quotes[event.instrument] = event;
      recent.push(event);
    } else if (event.type === 'freshness') {
      freshness[event.instrument] = event.state;
    } else {
      feedStatus = event.status;
    }
  }
  return { quotes, freshness, feedStatus, recent: recent.slice(-MAX_TICKS) };
}
