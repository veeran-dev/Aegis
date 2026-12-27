import { analyseSetup, type SetupAnalysis } from './setupAnalysis';
import { compareDays, type RuleSet } from './compareRunner';
import type { DaySource } from './daySource';
import type { SimReport } from './observer';
import {
  buildRunRules,
  RuleOverrideError,
  type RuleOverride,
} from './ruleOverrides';
import { checkSettings } from './settingsCatalog';
import type { SimRunner } from './simRunner';

const MAX_DAYS = 250;

/** Rule changes on top of the current rules; empty means the current rules. */
export interface SetupChoice {
  name: string;
  experiments: string[];
  overrides: Record<string, number>;
}

export interface SetupTestRequest {
  dates: string[];
  symbols: string[];
  setup: SetupChoice;
  /** What the setup is measured against. */
  against: SetupChoice;
}

export interface SetupTestSide {
  name: string;
  applied: RuleOverride[];
  analysis: SetupAnalysis;
}

export type SetupTestState =
  | { status: 'idle' }
  | { status: 'running'; date?: string; done: number; total: number }
  | {
      status: 'finished' | 'stopped';
      days: string[];
      symbols: string[];
      setup: SetupTestSide;
      against: SetupTestSide;
    }
  | { status: 'error'; error: string };

const SETUP = 'setup';
const AGAINST = 'against';

const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((v) => typeof v === 'string');

function parseChoice(value: unknown, fallback: string): SetupChoice {
  const raw = (value ?? {}) as Partial<Record<keyof SetupChoice, unknown>>;
  const experiments = raw.experiments ?? [];
  const overrides = raw.overrides ?? {};
  if (
    !isStrings(experiments) ||
    typeof overrides !== 'object' ||
    Array.isArray(overrides)
  ) {
    throw new RuleOverrideError('The setup is not valid');
  }
  checkSettings(overrides as Record<string, unknown>);
  return {
    name:
      typeof raw.name === 'string' && raw.name.trim()
        ? raw.name.trim().slice(0, 60)
        : fallback,
    experiments,
    overrides: overrides as Record<string, number>,
  };
}

/** Checks a request from the screen; throws RuleOverrideError with the reason. */
export function parseSetupTest(body: unknown): SetupTestRequest {
  const raw = (body ?? {}) as Partial<Record<keyof SetupTestRequest, unknown>>;
  if (!isStrings(raw.dates) || raw.dates.length === 0) {
    throw new RuleOverrideError('Pick at least one day');
  }
  if (raw.dates.length > MAX_DAYS) {
    throw new RuleOverrideError(`Pick at most ${MAX_DAYS} days`);
  }
  if (!isStrings(raw.symbols) || raw.symbols.length === 0) {
    throw new RuleOverrideError('Pick at least one stock');
  }
  return {
    dates: raw.dates,
    symbols: raw.symbols,
    setup: parseChoice(raw.setup, 'Your setup'),
    against: parseChoice(raw.against, 'Current rules'),
  };
}

function ruleSet(label: string, choice: SetupChoice): RuleSet {
  const { config, applied } = buildRunRules(
    choice.experiments,
    choice.overrides,
  );
  return { label, applied, ...(applied.length > 0 ? { config } : {}) };
}

/**
 * Runs one setup against another over the chosen days, one test at a time.
 * In memory only: neither the rules files nor the database change.
 */
export class SetupTester {
  private current: SetupTestState = { status: 'idle' };
  private runner: SimRunner | undefined;
  private stopRequested = false;

  constructor(private readonly onState: (state: SetupTestState) => void) {}

  get running(): boolean {
    return this.current.status === 'running';
  }

  state(): SetupTestState {
    return this.current;
  }

  stop(): void {
    if (!this.running) return;
    this.stopRequested = true;
    this.runner?.stop();
  }

  /** Never throws: a failure becomes the `error` state. */
  async run(source: DaySource, request: SetupTestRequest): Promise<void> {
    this.stopRequested = false;
    this.set({ status: 'running', done: 0, total: request.dates.length });
    try {
      const sets = [
        ruleSet(AGAINST, request.against),
        ruleSet(SETUP, request.setup),
      ];
      const reports = new Map<
        string,
        Array<Pick<SimReport, 'funnel' | 'blockers'>>
      >(sets.map((s) => [s.label, []]));
      const outcome = await compareDays(source, sets, {
        dates: request.dates,
        symbols: new Set(request.symbols),
        stopped: () => this.stopRequested,
        onRunner: (runner) => (this.runner = runner),
        onDay: (date, done, total) =>
          this.set({ status: 'running', date, done, total }),
        // Only what the analysis needs: full reports of many days are large.
        onReport: (label, _date, { funnel, blockers }) =>
          reports.get(label)?.push({ funnel, blockers }),
      });
      if (outcome.days.length === 0 && !this.stopRequested) {
        throw new Error('None of these days has data for the chosen stocks');
      }
      const side = (set: RuleSet, name: string): SetupTestSide => ({
        name,
        applied: set.applied,
        analysis: analyseSetup(
          outcome.results.get(set.label) ?? [],
          reports.get(set.label) ?? [],
        ),
      });
      this.set({
        status: this.stopRequested ? 'stopped' : 'finished',
        days: outcome.days,
        symbols: request.symbols,
        against: side(sets[0], request.against.name),
        setup: side(sets[1], request.setup.name),
      });
    } catch (error) {
      this.set({
        status: 'error',
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      this.runner = undefined;
    }
  }

  private set(state: SetupTestState): void {
    this.current = state;
    this.onState(state);
  }
}
