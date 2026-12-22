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
] as const;
const ALLOWED_KEYS = new Set(['regime.minNiftyMovePct']);

export interface RuleOverride {
  key: string;
  from: number;
  to: number;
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
