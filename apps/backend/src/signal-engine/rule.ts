import type { RuleResult } from '../types/signal';

export function rule(
  id: string,
  passed: boolean,
  detail: string,
  required = true,
): RuleResult {
  return { id, passed, required, detail };
}

/** True when every required result passed. */
export function allRequiredPassed(results: readonly RuleResult[]): boolean {
  return results.every((result) => !result.required || result.passed);
}

export function failedRequired(results: readonly RuleResult[]): RuleResult[] {
  return results.filter((result) => result.required && !result.passed);
}

/** Formats a price/indicator value for a rule's detail text. */
export function fmt(value: number): string {
  return Number.isFinite(value)
    ? String(Math.round(value * 10_000) / 10_000)
    : 'n/a';
}
