import type { DayOption, SetupChoice, SettingGroup } from './types';

export const INDEX = 'NSE:NIFTY 50';
export const CURRENT_RULES: SetupChoice = { name: 'Current rules', experiments: [], overrides: {} };

/** What the person is editing: switches, and typed text for each changed value. */
export interface Draft {
  experiments: string[];
  edits: Record<string, string>;
}

export const draftOf = (choice: SetupChoice): Draft => ({
  experiments: [...choice.experiments],
  edits: Object.fromEntries(Object.entries(choice.overrides).map(([key, value]) => [key, String(value)])),
});

/** Values that differ from the current rules, and why others are not usable. */
export function readDraft(
  groups: readonly SettingGroup[],
  edits: Readonly<Record<string, string>>,
): { overrides: Record<string, number>; problems: Record<string, string> } {
  const overrides: Record<string, number> = {};
  const problems: Record<string, string> = {};
  for (const setting of groups.flatMap((g) => g.settings)) {
    const text = edits[setting.key]?.trim();
    if (!text) continue;
    const value = Number(text);
    if (!Number.isFinite(value) || value < setting.min || value > setting.max) {
      problems[setting.key] = `Use a number from ${setting.min} to ${setting.max}`;
    } else if (setting.whole && !Number.isInteger(value)) {
      problems[setting.key] = 'Use a whole number';
    } else if (value !== setting.value) {
      overrides[setting.key] = value;
    }
  }
  return { overrides, problems };
}

/** Days from `from` to `to`, oldest first, whichever order they are given in. */
export function daysBetween(days: readonly DayOption[], from: string, to: string): DayOption[] {
  const [first, last] = from <= to ? [from, to] : [to, from];
  return days.filter((d) => d.date >= first && d.date <= last).sort((a, b) => a.date.localeCompare(b.date));
}

/** Every stock with data on at least one of the days. */
export const stocksOf = (days: readonly DayOption[]): string[] =>
  [...new Set(days.flatMap((d) => d.instruments.map((i) => i.symbol)))].filter((s) => s !== INDEX).sort();

/** Running total of the daily results. */
export function runningTotal(
  days: ReadonlyArray<{ date: string; netPnl: number }>,
): Array<{ date: string; total: number }> {
  let total = 0;
  return days.map(({ date, netPnl }) => ({ date, total: Math.round((total += netPnl) * 100) / 100 }));
}

/** File name part that configs/*.json accepts. */
export const configName = (name: string): string =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'my-setup';

/** The setup as a configs/*.json file for `npm run sim:compare` and the nightly run. */
export const configFile = (choice: SetupChoice): string =>
  `${JSON.stringify(
    {
      name: configName(choice.name),
      description: 'Saved from the simulator screen.',
      experiments: choice.experiments,
      overrides: choice.overrides,
    },
    null,
    2,
  )}\n`;

/** One line of the "earlier tests" list. */
export interface PastRun {
  id: string;
  name: string;
  choice: SetupChoice;
  /** "2026-12-22" or "2026-12-01 to 2026-12-22 (16 days)". */
  period: string;
  stocks: number;
  trades: number;
  netPnl: number;
  r: number;
}

export const periodOf = (days: readonly string[]): string =>
  days.length <= 1 ? days[0] ?? 'no days' : `${days[0]} to ${days[days.length - 1]} (${days.length} days)`;

/** Reads a list this browser saved earlier; anything unreadable is an empty list. */
export function readList<T>(key: string): T[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(value) ? (value as T[]) : [];
  } catch {
    return [];
  }
}

export function writeList<T>(key: string, list: readonly T[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch {
    // Storage is full or blocked: the list still works until the page closes.
  }
}

export const rupees = (value: number): string =>
  `${value < 0 ? '−' : ''}₹${Math.abs(Math.round(value)).toLocaleString('en-IN')}`;
