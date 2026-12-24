import { deepFreeze } from '../config/deepFreeze';

/**
 * Test plan for "stocks in play", fixed before any result was seen
 * (docs/research/stocks-in-play.md). Changing a value after a run makes that
 * run's result worthless; write a new plan with unseen data instead.
 */
export const inPlayPlan = deepFreeze({
  universeFile: 'ind_nifty500list.csv',
  from: '2024-10-17',
  to: '2026-12-23',
  /** First day of the second half. */
  secondHalfFrom: '2025-11-20',
  /** Stocks the idea was found on: never part of the test. */
  alreadySeen: [
    ...['ADANIENSOL', 'ADANIPOWER', 'DMART', 'BAJFINANCE', 'BEL', 'BRITANNIA'],
    ...['CIPLA', 'DIVISLAB', 'GAIL', 'HDFCAMC', 'HAL', 'HYUNDAI', 'LT'],
    ...['JINDALSTEL', 'MAZDOCK', 'ONGC', 'SOLARINDS', 'TMPV', 'TITAN'],
    ...['POWERGRID', 'MOTHERSON', 'UNIONBANK', 'ADANIENT', 'APOLLOHOSP'],
    ...['ASIANPAINT', 'AXISBANK', 'BANKBARODA', 'BHARTIARTL', 'BPCL', 'DLF'],
    ...['EICHERMOT', 'HCLTECH', 'HINDALCO', 'SBIN', 'ANGELONE', 'BLUESTARCO'],
    ...['BSE', 'CDSL', 'COFORGE', 'DIXON', 'FEDERALBNK', 'HINDCOPPER'],
    ...['KAYNES', 'RBLBANK', 'SUZLON', 'TATAELXSI'],
  ],
  eligible: {
    minHistoryDays: 20,
    minPreviousClose: 100,
    turnoverDays: 20,
    /** Rupees a day: 25 crore. */
    minAvgTurnover: 25e7,
    maxGapPct: 20,
    /** Shorter sessions (Muhurat trading, missing data) are skipped. */
    minCandles: 24,
  },
  signal: {
    rangeCandles: 2,
    volumeDays: 14,
    minOpeningVolumeRatio: 1.5,
    minStrengthPct: 1,
    /** Start of the last 15-minute candle whose close may trigger an entry. */
    lastCandleStart: '11:45',
  },
  exitAt: '15:15',
  costs: {
    tradeValue: 50_000,
    slippagePct: 0.15,
    alsoShowSlippagePct: [0.05, 0.1, 0.25],
  },
  pass: { minTrades: 500, minT: 3, bestDaysRemoved: 5 },
  slippage: { from: '09:45', to: '15:15' },
});

export type InPlayPlan = typeof inPlayPlan;
