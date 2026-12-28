import { deepFreeze } from '../config/deepFreeze';
import { rules, type RulesConfig } from '../config/rules';

/**
 * Sections of rules.ts that a what-if run may change. Time windows, the
 * engine and indicator periods stay fixed; risk.ts is not reachable at all.
 */
const ALLOWED_SECTIONS = [
  'orb',
  'breakout',
  'pullback',
  'filters',
  'cpr',
  'stop',
  'targets',
  'scoring',
  'manage',
  'practice',
  'dayRank',
  'room',
  'plannedProfit',
  'costFilter',
  'biggerMoves',
  'atrPlan',
  'dailyMovers',
  'morningPlan',
  'planRank',
  'nextLevel',
  'volumeExit',
] as const;
const ALLOWED_KEYS = new Set(['regime.minNiftyMovePct']);

export interface RuleOverride {
  key: string;
  from: number | string;
  to: number | string;
}

export class RuleOverrideError extends Error {}

/** Every numeric threshold a what-if run may change, with its live value. */
export function overridableRules(
  base: RulesConfig = rules,
): Array<{ key: string; value: number }> {
  const out: Array<{ key: string; value: number }> = [];
  const record = base as unknown as Record<string, Record<string, unknown>>;
  for (const section of ALLOWED_SECTIONS) {
    for (const [name, value] of Object.entries(record[section])) {
      if (typeof value === 'number') {
        out.push({ key: `${section}.${name}`, value });
      }
    }
  }
  for (const key of ALLOWED_KEYS) {
    const [section, name] = key.split('.');
    const value = record[section][name];
    if (typeof value === 'number') out.push({ key, value });
  }
  return out;
}

/**
 * Returns a frozen copy of `base` with `overrides` applied ("section.key" ->
 * number). Unknown or non-numeric keys, keys outside the allowlist and
 * negative or non-finite values are rejected. `base` is never modified.
 */
export function applyRuleOverrides(
  overrides: Readonly<Record<string, unknown>>,
  base: RulesConfig = rules,
): { config: RulesConfig; applied: RuleOverride[] } {
  const allowed = new Map(overridableRules(base).map((r) => [r.key, r.value]));
  const copy = JSON.parse(JSON.stringify(base)) as Record<
    string,
    Record<string, unknown>
  >;
  const applied: RuleOverride[] = [];
  for (const [key, raw] of Object.entries(overrides)) {
    const current = allowed.get(key);
    if (current === undefined) {
      throw new RuleOverrideError(`Rule ${key} cannot be overridden`);
    }
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
      throw new RuleOverrideError(
        `Rule ${key} needs a finite number >= 0, got ${String(raw)}`,
      );
    }
    if (raw === current) continue;
    const [section, name] = key.split('.');
    copy[section][name] = raw;
    applied.push({ key, from: current, to: raw });
  }
  return {
    config: deepFreeze(copy) as unknown as RulesConfig,
    applied,
  };
}

/**
 * Named rule experiments: switches that are not plain numbers. Each one is
 * off in config/rules.ts; a simulator run turns it on for that run only.
 * Add new experiments here, one idea each, so results can be compared.
 */
export const RULE_EXPERIMENTS = {
  orbTrendGate: {
    description:
      'ORB may run on a CPR range-likely day when Nifty trends in the trade direction',
    changes: [{ key: 'orb.dayTypeGate', value: 'CPR_OR_TREND' }],
  },
  volByTimeOfDay: {
    description:
      'Volume rules (A4, B5, C4, C6) compare each candle with the usual volume of its time slot',
    changes: [{ key: 'volume.basis', value: 'TIME_OF_DAY' }],
  },
  orbLite: {
    description:
      'ORB without the stock-direction match (A1) and the CPR day-type gate: the breakout side decides, within the regime',
    changes: [
      { key: 'orb.requireBias', value: false },
      { key: 'orb.dayTypeGate', value: 'OFF' },
    ],
  },
  sidewaysAllSetups: {
    description:
      'In a SIDEWAYS regime allow ORB and level breakouts too (not only pullbacks), at the sideways half size',
    changes: [{ key: 'regime.sidewaysSetups', value: 'ALL' }],
  },
  scoring: {
    description:
      'Confirmations cost penalty points instead of blocking; trend signals are grouped and capped, and size follows the score',
    changes: [{ key: 'scoring.mode', value: 'ON' }],
  },
  practice: {
    description:
      'Practice mode: a gap that keeps going and the first 30-minute breakout, with Nifty, when the rule set gives no signal',
    changes: [{ key: 'practice.enabled', value: true }],
  },
  dayRank: {
    description:
      'Every 30 minutes only the best-ranked watched stocks may open trades (volume so far and usual daily move)',
    changes: [{ key: 'dayRank.enabled', value: true }],
  },
  roomCheck: {
    description:
      'Skip a trade without enough room to the next real level, or with too little of the usual daily move left',
    changes: [{ key: 'room.enabled', value: true }],
  },
  minProfit: {
    description:
      'Skip a trade planned to make under ₹200 after charges and slippage',
    changes: [{ key: 'plannedProfit.enabled', value: true }],
  },
  biggerMoves: {
    description:
      'Setups on 15-minute candles, a 5-minute candle times the entry; stop beyond the 15-minute swing and wide enough for the charges; target at the first of R1 to R3 (buy) or S1 to S3 (sell) at least twice the stop away',
    changes: [{ key: 'biggerMoves.enabled', value: true }],
  },
  costFilter: {
    description:
      'Skip a trade whose target gain is under 3 times its full cost (brokerage, STT, GST, other charges and slippage)',
    changes: [{ key: 'costFilter.enabled', value: true }],
  },
  atrPlan: {
    description:
      'Stop and target from the 5-minute and 15-minute ATR, never closer than the charges allow; one target for the whole position',
    changes: [{ key: 'atrPlan.enabled', value: true }],
  },
  dailyMovers: {
    description:
      'Watch only stocks that ranged 1.5% or more with ₹100 crore or more traded on at least 8 of their last 10 days',
    changes: [{ key: 'dailyMovers.enabled', value: true }],
  },
  morningPlan: {
    description:
      'Prepare 10 stocks before the open, each with a level, stop and target; trade only the first 3 that break their level with volume and Nifty behind them',
    changes: [{ key: 'morningPlan.enabled', value: true }],
  },
  planByProfit: {
    description:
      'The morning plan, ranked by planned profit for the same money: the best 3 are traded, the next ones are reserves from 11:00',
    changes: [
      { key: 'morningPlan.enabled', value: true },
      { key: 'planRank.enabled', value: true },
      { key: 'planRank.by', value: 'PROFIT' },
    ],
  },
  planByExpected: {
    description:
      "The morning plan, ranked by the average result of each stock's own past breaks, after costs",
    changes: [
      { key: 'morningPlan.enabled', value: true },
      { key: 'planRank.enabled', value: true },
      { key: 'planRank.by', value: 'EXPECTED' },
    ],
  },
  planByScanner: {
    description:
      "The morning plan with picks and reserves in the scanner's order, to see what the ranking itself adds",
    changes: [
      { key: 'morningPlan.enabled', value: true },
      { key: 'planRank.enabled', value: true },
      { key: 'planRank.by', value: 'SCANNER' },
    ],
  },
  nextLevel: {
    description:
      'With biggerMoves: when a level breaks on strong volume, move the stop up behind it and aim for the next level',
    changes: [{ key: 'nextLevel.enabled', value: true }],
  },
  volumeExit: {
    description: 'Close a trade when a heavy 5-minute candle closes against it',
    changes: [{ key: 'volumeExit.enabled', value: true }],
  },
} as const satisfies Record<
  string,
  {
    description: string;
    changes: ReadonlyArray<{ key: string; value: string | boolean }>;
  }
>;

export type RuleExperiment = keyof typeof RULE_EXPERIMENTS;

export function isRuleExperiment(name: string): name is RuleExperiment {
  return Object.prototype.hasOwnProperty.call(RULE_EXPERIMENTS, name);
}

/**
 * Returns a frozen copy of `base` with the named experiments switched on.
 * Unknown names are rejected; `base` is never modified.
 */
export function applyRuleExperiments(
  names: readonly unknown[],
  base: RulesConfig = rules,
): { config: RulesConfig; applied: RuleOverride[] } {
  const copy = JSON.parse(JSON.stringify(base)) as Record<
    string,
    Record<string, unknown>
  >;
  const applied: RuleOverride[] = [];
  for (const name of new Set(names)) {
    if (typeof name !== 'string' || !isRuleExperiment(name)) {
      throw new RuleOverrideError(
        `Unknown experiment ${String(name)}; known: ${Object.keys(
          RULE_EXPERIMENTS,
        ).join(', ')}`,
      );
    }
    for (const { key, value } of RULE_EXPERIMENTS[name].changes) {
      const [section, field] = key.split('.');
      const from = copy[section][field];
      if (from === value) continue;
      copy[section][field] = value;
      applied.push({ key, from: String(from), to: String(value) });
    }
  }
  return { config: deepFreeze(copy) as unknown as RulesConfig, applied };
}

/** Experiments first, then numeric overrides on top: the config of one run. */
export function buildRunRules(
  experiments: readonly unknown[],
  overrides: Readonly<Record<string, unknown>>,
  base: RulesConfig = rules,
): { config: RulesConfig; applied: RuleOverride[] } {
  const withExperiments = applyRuleExperiments(experiments, base);
  const withOverrides = applyRuleOverrides(overrides, withExperiments.config);
  return {
    config: withOverrides.config,
    applied: [...withExperiments.applied, ...withOverrides.applied],
  };
}
