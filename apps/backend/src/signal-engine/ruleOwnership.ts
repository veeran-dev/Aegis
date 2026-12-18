/**
 * Rules from docs/rules.md that are real rules of the system but are enforced
 * by another module, with the module that owns them. The signal engine records
 * these IDs so every rule in the rule set can be traced to the code that
 * implements it.
 */
export const EXTERNALLY_ENFORCED_RULES: Readonly<Record<string, string>> = {
  S6: 'execution: places the broker-side SL-M right after the entry fill',
  S7: 'execution: a stop is only ever moved in the trade direction',
  T4: 'execution: trailing instead of a fixed T2 on strong trend days',
  M1: 'execution: stop hit exits everything (broker SL-M)',
  M2: 'execution: 15:15 square-off',
  M3: 'execution: T1 sells 50% and moves the stop to breakeven',
  M4: 'execution: T2 exits the rest',
  M5: 'execution: VWAP lost on a 5m close exits',
  M6: 'execution: time stop after 12 candles below +0.5R',
  M7: 'execution: adverse HIGH-impact news exits',
  M8: 'execution: trailing stop after T1',
  M9: 'execution: stall at a level tightens the stop',
  M10: 'execution: never add to a loser, never widen a stop',
};
