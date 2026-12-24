import { istDate, istMinutesOfDay, parseHhmm } from '../clock/ist';
import { riskConfig } from '../config/risk';
import { rules, type RulesConfig } from '../config/rules';
import { ratesFor } from '../shared/charges';
import { directionOf } from '../shared/direction';
import { minimumMove } from '../shared/tradeCost';
import type { Side } from '../types/core';
import type { IndicatorSnapshot } from '../types/indicators';
import type { RuleResult, SetupName, Signal } from '../types/signal';
import type { EvaluationInput, EvaluationResult } from './evaluate';
import { evaluateGates } from './layers/gates';
import { failedRequired, fmt, rule } from './rule';
import { roundToTick } from './tick';

/** Absorbs floating-point noise on a gap of exactly the limit. */
const EPSILON = 1e-9;
const MINUTE_MS = 60_000;
const FIVE_MINUTES = 5;
const SESSION_OPEN = '09:15';

const minutesSinceOpen = (ts: Date): number =>
  istMinutesOfDay(ts) - parseHhmm(SESSION_OPEN);

export interface PracticeInput extends EvaluationInput {
  /** Today's closed 5m snapshots of the index, oldest first. */
  indexWindow: readonly IndicatorSnapshot[];
  indexPreviousClose: number | undefined;
  /** This stock already had a practice signal today. */
  taken: boolean;
}

/**
 * Practice mode (docs/rules.md, "Practice mode"): two simple entries that
 * trade on most days, so the paper system produces trades to learn from. It
 * runs only against the in-process PaperBroker and only when the rule set
 * itself gave no signal. The entries are not profitable in tests on past data.
 *
 * - PRACTICE_GAP: opened over `minGapPct` away from the previous close and, at
 *   `gapCheckAt`, still beyond its open in the gap's direction.
 * - PRACTICE_ORB: the first 15-minute close beyond the first 30 minutes' range.
 *
 * Both need the Nifty to be on the same side of its previous close and of
 * today's open. The stop is the structure's, but never closer than the risk
 * limits' cost check can accept. The risk manager still decides every trade.
 *
 * Returns undefined when it is not a moment practice mode looks at.
 */
export function evaluatePractice(
  input: PracticeInput,
  config: RulesConfig = rules,
): EvaluationResult | undefined {
  const { snapshot, levels, window } = input;
  const p = config.practice;
  const minutes = istMinutesOfDay(snapshot.ts);
  if (snapshot.dirty || input.machineState !== 'IDLE' || input.taken) return;
  if (!levels || !input.regime) return;
  if (minutes < parseHhmm(p.gapCheckAt) || minutes > parseHhmm(p.orbUntil))
    return;
  const sinceOpen = minutesSinceOpen(snapshot.ts);
  if (sinceOpen % p.closeMinutes !== 0) return;

  const found =
    minutes === parseHhmm(p.gapCheckAt)
      ? gapEntry(window, levels.pdc, config)
      : rangeEntry(window, config);
  if (!found) return;

  const { side, setup } = found;
  const dir = directionOf(side);
  const gates = evaluateGates({ ...input.gates, now: snapshot.ts }, config);
  const index = input.indexWindow[input.indexWindow.length - 1];
  const indexOpen = input.indexWindow[0]?.open;
  const indexClose = index?.close;
  const pdc = input.indexPreviousClose;
  const results: RuleResult[] = [
    ...gates.results,
    rule('P1', true, found.detail),
    rule(
      'P2',
      window.length * FIVE_MINUTES === sinceOpen,
      `${window.length} of ${sinceOpen / FIVE_MINUTES} candles since the open`,
    ),
    rule(
      'P3',
      index?.ts.getTime() === snapshot.ts.getTime() &&
        indexClose !== undefined &&
        pdc !== undefined &&
        dir.beyond(indexClose, pdc) &&
        dir.beyond(indexClose, indexOpen),
      `Nifty ${fmt(indexClose ?? Number.NaN)}, previous close ${fmt(
        pdc ?? Number.NaN,
      )}, open ${fmt(indexOpen ?? Number.NaN)}`,
    ),
  ];

  const { sector } = input;
  results.push(
    rule(
      'P5',
      dir.sign * input.newsScore > -config.filters.newsBlock,
      `news score ${fmt(input.newsScore)}`,
    ),
    rule(
      'P6',
      sector === undefined || !input.openSectors.has(sector),
      sector === undefined ? 'sector unknown, not checked' : `sector ${sector}`,
    ),
  );

  // A limit slightly beyond the close: fills now, never far from the price.
  const entry = roundToTick(
    dir.shift(snapshot.close, snapshot.close * p.entryOffsetPct),
    input.tickSize,
  );
  const least =
    (minimumMove(ratesFor(istDate(snapshot.ts))).stopPct / 100) *
    p.minStopMargin *
    entry;
  const structure = dir.distance(entry, found.structure);
  const stopLoss = roundToTick(
    dir.back(entry, Math.max(structure, least)),
    input.tickSize,
  );
  const risk = roundToTick(Math.abs(entry - stopLoss), input.tickSize);
  results.push(
    rule(
      'P4',
      risk > 0 && risk / entry <= riskConfig.maxStopDistancePct,
      `stop ${fmt(stopLoss)} is ${fmt((risk / entry) * 100)}% away (${
        structure < least ? 'widened to cover charges' : 'at the structure'
      }), at most ${fmt(riskConfig.maxStopDistancePct * 100)}%`,
    ),
  );

  const failed = failedRequired(results);
  const base = {
    symbol: input.symbol,
    ts: snapshot.ts,
    layer: gates.ok ? (3 as const) : (0 as const),
    regime: input.regime,
    bias: dir.bias,
    setupTried: [setup],
    results,
  };
  if (failed.length > 0) {
    return {
      evaluation: {
        ...base,
        outcome: 'SKIPPED',
        reason: `practice failed: ${failed.map((r) => r.id).join(',')}`,
      },
    };
  }

  const signal: Signal = {
    id: input.newId(),
    symbol: input.symbol,
    side,
    setup,
    entryType: 'LIMIT',
    entry,
    stopLoss,
    riskPerShare: risk,
    t1: roundToTick(
      dir.shift(entry, config.targets.t1R * risk),
      input.tickSize,
    ),
    t2: roundToTick(
      dir.shift(entry, config.targets.t2R * risk),
      input.tickSize,
    ),
    sizeMultiplier: 1,
    validUntil: new Date(
      snapshot.ts.getTime() + p.validCandles * FIVE_MINUTES * MINUTE_MS,
    ),
    newsScore: input.newsScore,
    regime: input.regime,
    rules: results,
    rulesVersion: `${config.version}+practice`,
    createdAt: input.createdAt,
  };
  // Practice signals rank below every signal of the rule set (score 0).
  return { evaluation: { ...base, outcome: 'SIGNAL' }, signal, score: 0 };
}

interface Entry {
  setup: SetupName;
  side: Side;
  /** Price that proves the idea wrong, before the minimum distance. */
  structure: number;
  detail: string;
}

function gapEntry(
  window: readonly IndicatorSnapshot[],
  previousClose: number,
  config: RulesConfig,
): Entry | undefined {
  const { open } = window[0];
  const { close } = window[window.length - 1];
  const gapPct = (open / previousClose - 1) * 100;
  if (Math.abs(gapPct) <= config.practice.minGapPct + EPSILON) return undefined;
  const side: Side = gapPct > 0 ? 'BUY' : 'SELL';
  const dir = directionOf(side);
  if (!dir.beyond(close, open)) return undefined;
  return {
    setup: 'PRACTICE_GAP',
    side,
    structure: dir.worst(...window.map((c) => dir.adverse(c))),
    detail: `gap ${fmt(gapPct)}%, open ${fmt(open)}, still beyond it at ${fmt(
      close,
    )}`,
  };
}

function rangeEntry(
  window: readonly IndicatorSnapshot[],
  config: RulesConfig,
): Entry | undefined {
  const { rangeCandles, closeMinutes } = config.practice;
  const range = window.slice(0, rangeCandles);
  const later = window.slice(rangeCandles);
  if (range.length < rangeCandles || later.length === 0) return undefined;
  const high = Math.max(...range.map((c) => c.high));
  const low = Math.min(...range.map((c) => c.low));
  // Only 15-minute closes count, and only the first one outside the range.
  const outside = later
    .filter((c) => minutesSinceOpen(c.ts) % closeMinutes === 0)
    .filter((c) => c.close > high || c.close < low);
  const last = window[window.length - 1];
  if (outside.length !== 1 || outside[0] !== last) return undefined;
  const side: Side = last.close > high ? 'BUY' : 'SELL';
  return {
    setup: 'PRACTICE_ORB',
    side,
    structure: side === 'BUY' ? low : high,
    detail: `close ${fmt(last.close)} outside the first ${
      rangeCandles * FIVE_MINUTES
    } minutes ${fmt(low)}-${fmt(high)}`,
  };
}
