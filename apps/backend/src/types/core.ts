export const TRADING_MODES = ['backtest', 'replay', 'paper', 'live'] as const;
export type TradingMode = (typeof TRADING_MODES)[number];

export const MODULE_NAMES = [
  'market-data',
  'levels',
  'indicators',
  'news',
  'signal-engine',
  'risk-manager',
  'execution',
  'logger',
  'orchestrator',
  'scanner',
] as const;
export type ModuleName = (typeof MODULE_NAMES)[number];

export type Exchange = 'NSE' | 'BSE';
export type Side = 'BUY' | 'SELL';
export type Timeframe = '5m' | '15m' | '1d';
export type IntradayTimeframe = Exclude<Timeframe, '1d'>;

export type Regime = 'TREND_UP' | 'TREND_DOWN' | 'SIDEWAYS';
export type FeedState = 'HEALTHY' | 'DEGRADED' | 'DOWN';
export type AlertLevel = 'info' | 'warn' | 'error' | 'critical';
