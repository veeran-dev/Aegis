import { deepFreeze } from './deepFreeze';

/**
 * Daily picks (docs/picks.md): a list of stocks with our own target, made
 * after the close for the next session. It records only. No trading code reads
 * this file or the picks tables.
 */
export const picksConfig = deepFreeze({
  /** The pool the model learns from: the most traded shares of each past day. */
  trainingPool: {
    size: 200,
    turnoverSessions: 60,
    minPrice: 50,
    minHistorySessions: 250,
  },
  model: {
    /** Sessions the model learns from, and the fewest it accepts. */
    trainSessions: 500,
    minTrainSessions: 200,
    /** Ridge strength per training row. */
    ridge: 0.1,
    /** Outcomes beyond this many ATR are cut, so one shock cannot steer it. */
    clipAtr: 3,
    marketSymbol: 'NIFTYBEES',
    marketAverageSessions: 100,
  },
  intraday: {
    /** Entry at the open, exit at the same day's close at the latest. */
    sessions: 1,
    stopAtr: 0.5,
    minStopPct: 0.75,
    maxStopPct: 1.5,
    costPct: 0.256,
  },
  swing: {
    sessions: 10,
    stopAtr: 2,
    minStopPct: 0,
    maxStopPct: 100,
    costPct: 0.46,
  },
  /** Targets tried, as multiples of the stop distance. */
  targetMultiples: [1.5, 2, 2.5],
  /** Best stocks of each past day used to measure how often targets are reached. */
  measuredPerDay: 10,
  /** Sessions of prices loaded: training, its longest look-back and a margin. */
  historySessions: 770,
  /** Stocks saved each day, best first. */
  listed: { INTRADAY: 5, SWING: 5 },
  choice: {
    /** Money for the day, shared equally by the chosen stocks. */
    budget: 100_000,
    /** Stocks chosen from the list; 2 to 4 together. */
    count: { INTRADAY: 2, SWING: 1 },
    /** Least profit at the target after all costs, in rupees. */
    minProfit: 240,
    /** At most this many chosen from one industry. */
    perIndustry: 1,
    /** Assumed loss to slippage, both sides together, percent. */
    slippagePct: { INTRADAY: 0.15, SWING: 0.2 },
    /** A swing pick with a fundamental score at or below this is not chosen. */
    weakFundamentals: 25,
  },
  news: {
    /** Announcements used are at most this old. */
    lookbackHours: 72,
    perStock: 5,
    maxChars: 600,
    /** Takes from_date and to_date, needs no cookies. */
    filingsUrl:
      'https://www.nseindia.in/api/corporate-announcements?index=equities',
    timeoutMs: 30_000,
  },
  fundamentals: {
    /** Saved fundamentals this recent are used without asking DalalOS. */
    reuseDays: 7,
    /** Older ones, up to this age, are used only when DalalOS fails. */
    fallbackDays: 30,
    /** Least time between calls. DalalOS's free plan allows 30 a minute. */
    gapMs: 2_200,
    /** After a rate limit: how long to wait, and how often in one run. */
    retryWaitMs: 60_000,
    retries: 2,
  },
  ai: {
    /** One request a day for the whole list. Needs ANTHROPIC_API_KEY. */
    model: 'claude-opus-5-6',
    effort: 'medium' as const,
    maxTokens: 16_000,
    timeoutMs: 300_000,
  },
  universe: {
    foListUrl: 'https://nsearchives.nseindia.com/content/fo/fo_mktlots.csv',
    /** Fewer names than this means the file is broken. */
    minFoStocks: 100,
    timeoutMs: 30_000,
  },
  /** The new list `npm run day` makes before it starts Aegis. */
  morning: {
    /** Later than this Aegis starts at once, with the saved list. */
    notAfter: '09:05',
    /** A list made this recently is not made again. */
    reuseMinutes: 45,
    /** Aegis does not wait longer than this for the new list. */
    limitMs: 300_000,
  },
  /** The list for a session cannot be changed after it opens. */
  sessionOpen: '09:15',
  /** `npm run picks:test` lists this many a day and also shows the best few. */
  test: {
    defaultFrom: '2025-01',
    earliestFrom: '2022-01',
    perDay: 10,
    best: 3,
  },
});

export type PicksConfig = typeof picksConfig;
export type HorizonConfig = PicksConfig['intraday'] | PicksConfig['swing'];
