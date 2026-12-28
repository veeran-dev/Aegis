/**
 * How rule ids group into setups, shared by everything that reports on rule
 * evaluations (simulator report, dashboard timeline), so they agree on what a
 * near miss is.
 */
export const SETUP_OF: ReadonlyArray<readonly [RegExp, string]> = [
  [/^A(\d|_)/, 'ORB'],
  [/^B(\d|_)/, 'LEVEL_BREAKOUT'],
  [/^C(\d|_)/, 'VWAP_PULLBACK'],
  [/^MP_/, 'MORNING_PLAN'],
  [/^P\d/, 'PRACTICE'],
  [/^F\d/, 'FILTERS'],
  [/^(SCORE|DAY_RANK|ROOM|MIN_PROFIT|COST_MULTIPLE|(BIG|ATR)_\w+)$/, 'FILTERS'],
];

/** Preconditions that only say "not this setup's time": not a near miss. */
export const WINDOW_RULES: ReadonlySet<string> = new Set([
  'A_WINDOW',
  'B_WINDOW',
  'B_LUNCH',
  'C_WINDOW',
]);

/**
 * The last rule of each setup. Setups stop at the first failing group (A_DAYTYPE,
 * C3, B2...), so a setup whose last rule is missing was never fully checked:
 * one failure there is not "missed by one rule".
 */
export const LAST_RULE: Readonly<Record<string, string>> = {
  ORB: 'A6',
  LEVEL_BREAKOUT: 'B7',
  VWAP_PULLBACK: 'C7',
  MORNING_PLAN: 'MP_NEWS',
};

export const setupOf = (id: string): string | undefined =>
  SETUP_OF.find(([pattern]) => pattern.test(id))?.[1];
