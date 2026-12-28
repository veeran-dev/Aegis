import { deepFreeze } from './deepFreeze';

/**
 * Monthly swing rule, paper only (docs/swing.md). It is separate from the
 * intraday system: own switch (SWING_MODE), tables, money and limits
 * (swingRisk.ts). Intraday code does not read this file.
 */
export const swingConfig = deepFreeze({
  /** Paper account: first day that counts, and the money it starts with. */
  startDate: '2026-12-31',
  capital: 200_000,
  rule: {
    /** Shares compared each month: the most traded ones. */
    poolSize: 200,
    /** Sessions used for the median traded value. */
    turnoverSessions: 60,
    minPrice: 50,
    /** Sessions a share must have traded before it is considered. */
    minHistorySessions: 250,
    /** Strength = return over `returnSessions`, leaving out the latest `skipSessions`. */
    returnSessions: 126,
    skipSessions: 5,
    /** Swing = standard deviation of daily log returns over these sessions. */
    volatilitySessions: 126,
    minVolatilitySessions: 100,
    /** Hold this many, and keep one until it ranks worse than `keepRank`. */
    holdings: 10,
    keepRank: 20,
    /** No shares are held after a month that ends with this ETF below its average. */
    marketSymbol: 'NIFTYBEES',
    marketAverageSessions: 100,
  },
  /** Sessions loaded for a ranking; covers every look-back above. */
  historySessions: 290,
  /** A missing close is filled with the last one for at most this many sessions. */
  maxFillSessions: 5,
  /** Paper fills: prices are this much worse than the open or the stop. */
  slippagePct: 0.001,
  corporateActions: {
    /** A split or bonus is applied only if the open agrees within this fraction. */
    ratioTolerance: 0.25,
    /** A demerger or rights issue counts when the open is below this part of the last close. */
    valueDropBelow: 0.93,
  },
  /** Warn when a held share has not traded for this many sessions. */
  warnUntradedSessions: 5,
  download: {
    concurrency: 4,
    timeoutMs: 60_000,
    retries: 2,
    retryDelayMs: 2_000,
  },
  /** `npm run swing:test`: the same rule over past months. */
  test: {
    /** First month tested when --from is not given. */
    defaultFrom: '2025-01',
    /** Earliest month; needs NSE files from December 2019, the oldest checked. */
    earliestFrom: '2021-03',
    /** NSE has no ASM/GSM file before this date, so no share is skipped. */
    surveillanceFrom: '2024-12-06',
    logDir: 'logs/swing',
  },
  /** NSE publishes the day's file in the evening; before this it is not expected. */
  fileReadyAfter: '18:00',
  calendar: {
    /** The holiday list below is complete up to this date. */
    completeThrough: '2027-12-31',
    /** Weekdays without trading. 2027 is from NSE circular CMTR78111. */
    holidays: [
      '2019-12-25',
      '2020-02-21',
      '2020-03-10',
      '2020-04-02',
      '2020-04-06',
      '2020-04-10',
      '2020-04-14',
      '2020-05-01',
      '2020-05-25',
      '2020-10-02',
      '2020-11-16',
      '2020-11-30',
      '2020-12-25',
      '2021-01-26',
      '2021-03-11',
      '2021-03-29',
      '2021-04-02',
      '2021-04-14',
      '2021-04-21',
      '2021-05-13',
      '2021-07-21',
      '2021-08-19',
      '2021-09-10',
      '2021-10-15',
      '2021-11-04',
      '2021-11-05',
      '2021-11-19',
      '2022-01-26',
      '2022-03-01',
      '2022-03-18',
      '2022-04-14',
      '2022-04-15',
      '2022-05-03',
      '2022-08-09',
      '2022-08-15',
      '2022-08-31',
      '2022-10-05',
      '2022-10-26',
      '2022-11-08',
      '2023-01-26',
      '2023-03-07',
      '2023-03-30',
      '2023-04-04',
      '2023-04-07',
      '2023-04-14',
      '2023-05-01',
      '2023-06-29',
      '2023-08-15',
      '2023-09-19',
      '2023-10-02',
      '2023-10-24',
      '2023-11-14',
      '2023-11-27',
      '2023-12-25',
      '2024-01-22',
      '2024-01-26',
      '2024-03-08',
      '2024-03-25',
      '2024-03-29',
      '2024-04-11',
      '2024-04-17',
      '2024-05-01',
      '2024-05-20',
      '2024-06-17',
      '2024-07-17',
      '2024-08-15',
      '2024-10-02',
      '2024-11-15',
      '2024-11-20',
      '2024-12-25',
      '2025-02-26',
      '2025-03-14',
      '2025-03-31',
      '2025-04-10',
      '2025-04-14',
      '2025-04-18',
      '2025-05-01',
      '2025-08-15',
      '2025-08-27',
      '2025-10-02',
      '2025-10-22',
      '2025-11-05',
      '2025-12-25',
      '2026-01-15',
      '2026-01-26',
      '2026-03-03',
      '2026-03-26',
      '2026-03-31',
      '2026-04-03',
      '2026-04-14',
      '2026-05-01',
      '2026-05-28',
      '2026-06-26',
      '2026-09-14',
      '2026-10-02',
      '2026-10-20',
      '2026-11-10',
      '2026-11-24',
      '2026-12-25',
      '2027-01-26',
      '2027-03-10',
      '2027-03-22',
      '2027-03-26',
      '2027-04-14',
      '2027-04-15',
      '2027-04-19',
      '2027-05-17',
      '2027-06-16',
      '2027-10-29',
    ],
    /** Weekend days with a full session. */
    specialSessions: [
      '2020-02-01',
      '2024-01-20',
      '2024-03-02',
      '2024-05-18',
      '2025-02-01',
      '2026-02-01',
    ],
  },
});

export type SwingConfig = typeof swingConfig;
