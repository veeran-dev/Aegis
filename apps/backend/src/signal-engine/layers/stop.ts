import { rules, type RulesConfig } from '../../config/rules';
import type { RuleResult } from '../../types/signal';
import { fmt, rule } from '../rule';
import type { Direction } from '../../shared/direction';
import { roundToTick } from '../tick';

export type StopOutcome =
  | { ok: true; stop: number; risk: number; results: RuleResult[] }
  | { ok: false; results: RuleResult[] };

/**
 * Layer 5: stop loss (rules section 8, rules S1-S5).
 *
 * The stop sits at the structure minus a buffer, widened to at least
 * `0.5 x ATR5` and never tightened: a stop wider than `1.5 x ATR5` skips the
 * trade (S4). S6 (broker stop) and S7 (only move in favour) belong to the
 * execution module.
 */
export function computeStop(
  dir: Direction,
  entry: number,
  structureStop: number,
  atr5: number,
  tick: number,
  options: { buffer?: number } = {},
  config: RulesConfig = rules,
): StopOutcome {
  const buffer =
    options.buffer ??
    Math.max(config.stop.bufferAtr * atr5, config.stop.bufferTicks * tick);
  const minRisk = config.stop.minRiskAtr * atr5;
  const maxRisk = config.stop.maxRiskAtr * atr5;

  let stop = dir.back(structureStop, buffer);
  let risk = dir.distance(entry, stop);
  const results: RuleResult[] = [
    rule('S1', true, 'every signal carries a stop before any order is sent'),
    rule(
      'S2',
      risk > 0,
      `stop ${fmt(stop)} = structure ${fmt(structureStop)} minus buffer ${fmt(
        buffer,
      )}`,
    ),
  ];
  if (!(risk > 0)) return { ok: false, results };

  const widened = risk < minRisk;
  if (widened) {
    stop = dir.back(entry, minRisk);
    risk = minRisk;
  }
  results.push(
    rule(
      'S3',
      true,
      widened
        ? `risk widened to the minimum ${fmt(minRisk)} (0.5 x ATR5)`
        : `risk ${fmt(risk)} >= minimum ${fmt(minRisk)}`,
      false,
    ),
  );

  results.push(
    rule(
      'S4',
      risk <= maxRisk,
      `risk ${fmt(risk)} <= maximum ${fmt(
        maxRisk,
      )} (1.5 x ATR5); a wide stop is never tightened`,
    ),
    // The 0.3%-1.5% of price bounds are the risk manager's MIN/MAX_STOP_DISTANCE.
    rule(
      'S5',
      true,
      'stop distance limits are enforced by the risk manager',
      false,
    ),
  );
  if (risk > maxRisk) return { ok: false, results };

  const rounded = roundToTick(stop, tick);
  return {
    ok: true,
    stop: rounded,
    risk: roundToTick(Math.abs(entry - rounded), tick),
    results,
  };
}
