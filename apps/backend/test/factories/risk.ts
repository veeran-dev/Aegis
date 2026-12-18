import { riskConfig } from '../../src/config/risk';
import type { MarketView } from '../../src/risk-manager/ports';
import type { AccountState } from '../../src/types/risk';
import type { Signal } from '../../src/types/signal';

export const istTime = (time: string, date = '2026-12-17'): Date =>
  new Date(`${date}T${time}.000+05:30`);

/** A BUY signal that passes every check against `account()` and `market()`. */
export function riskSignal(overrides: Partial<Signal> = {}): Signal {
  return {
    id: 'sig-1',
    symbol: 'NSE:TCS',
    side: 'BUY',
    setup: 'VWAP_PULLBACK',
    entryType: 'STOP',
    entry: 1_000,
    stopLoss: 992,
    riskPerShare: 8,
    t1: 1_008,
    t2: 1_016,
    sizeMultiplier: 1,
    validUntil: istTime('10:35:00'),
    newsScore: 0,
    regime: 'TREND_UP',
    rules: [],
    rulesVersion: 'v1',
    createdAt: istTime('10:29:50'),
    ...overrides,
  };
}

export function riskAccount(
  overrides: Partial<AccountState> = {},
): AccountState {
  return {
    capital: riskConfig.capital,
    availableMargin: 100_000,
    realizedPnl: 0,
    unrealizedPnl: 0,
    openPositions: [],
    pending: [],
    tradesToday: 0,
    lossesInARow: 0,
    killSwitch: false,
    lastStopOutAt: {},
    ...overrides,
  };
}

export function riskMarket(overrides: Partial<MarketView> = {}): MarketView {
  return {
    now: istTime('10:30:00'),
    feed: 'HEALTHY',
    quote: {
      ltp: 1_000.5,
      bestBid: 1_000.4,
      bestAsk: 1_000.5,
      upperCircuit: 1_200,
      lowerCircuit: 800,
      depthBuyQty: 1_000,
      depthSellQty: 1_000,
    },
    restricted: false,
    recentNews: [],
    ...overrides,
  };
}
