import { istMinutesOfDay, parseHhmm } from '../../clock/ist';
import { rules, type RulesConfig } from '../../config/rules';
import type { ScheduledEvent } from '../../config/referenceData';
import type { FeedState } from '../../types/core';
import type { RuleResult } from '../../types/signal';
import { allRequiredPassed, fmt, rule } from '../rule';

export interface GateInput {
  /** End of the evaluated 5m candle. */
  now: Date;
  killSwitch: boolean;
  /** Undefined until the first `feed.health` event (treated as not healthy). */
  feed: FeedState | undefined;
  tradesToday: number;
  maxTradesPerDay: number;
  /** A scheduled event starting within the next 15 minutes, if any. */
  upcomingEvent: ScheduledEvent | undefined;
  /** Latest Nifty 15m change in percent, if known. */
  niftyChange15mPct: number | undefined;
  /** A Nifty shock was seen less than `shockPauseMinutes` ago. */
  niftyShockActive: boolean;
}

export interface GateOutcome {
  /** No new entries when false. */
  ok: boolean;
  /** G5: 12:00-13:00, only VWAP_PULLBACK may fire. */
  lunch: boolean;
  results: RuleResult[];
}

/**
 * Layer 0: global gates (G1-G8). Every gate is evaluated so the log shows all
 * reasons; the day is tradable only if every required gate passes.
 */
export function evaluateGates(
  input: GateInput,
  config: RulesConfig = rules,
): GateOutcome {
  const minutes = istMinutesOfDay(input.now);
  const lunch =
    minutes >= parseHhmm(config.time.lunch[0]) &&
    minutes < parseHhmm(config.time.lunch[1]);
  const change = input.niftyChange15mPct;

  const results = [
    rule(
      'G1',
      !input.killSwitch,
      input.killSwitch ? 'kill switch is on' : 'kill switch off',
    ),
    rule('G2', input.feed === 'HEALTHY', `feed ${input.feed ?? 'unknown'}`),
    rule(
      'G3',
      minutes >= parseHhmm('09:30'),
      'no entries before 09:30 (opening range forming)',
    ),
    rule(
      'G4',
      minutes < parseHhmm(config.time.cutoff),
      `no new entries from ${config.time.cutoff}`,
    ),
    // G5 restricts which setups may fire; it never blocks the day by itself.
    rule(
      'G5',
      true,
      lunch
        ? 'lunch window: only VWAP_PULLBACK allowed'
        : 'not in lunch window',
      false,
    ),
    rule(
      'G6',
      input.tradesToday < input.maxTradesPerDay,
      `${input.tradesToday}/${input.maxTradesPerDay} trades today`,
    ),
    rule(
      'G7',
      input.upcomingEvent === undefined,
      input.upcomingEvent
        ? `scheduled event within 15 min: ${input.upcomingEvent.name}`
        : 'no scheduled event within 15 min',
    ),
    rule(
      'G8',
      !input.niftyShockActive,
      input.niftyShockActive
        ? `Nifty 15m shock (${fmt(change ?? Number.NaN)}%), paused`
        : `Nifty 15m change ${fmt(change ?? Number.NaN)}%`,
    ),
  ];
  return { ok: allRequiredPassed(results), lunch, results };
}

/** G8 trigger: |Nifty 15m change| above the shock threshold. */
export function isNiftyShock(
  change15mPct: number,
  config: RulesConfig = rules,
): boolean {
  return Math.abs(change15mPct) > config.regime.shockPct15m;
}
