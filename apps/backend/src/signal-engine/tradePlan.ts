import { istDate } from '../clock/ist';
import { riskConfig } from '../config/risk';
import { rules, type RulesConfig } from '../config/rules';
import {
  computeCharges,
  MissingCostRatesError,
  ratesFor,
} from '../shared/charges';
import { directionOf } from '../shared/direction';
import { minimumMove } from '../shared/tradeCost';
import type { IndicatorSnapshot } from '../types/indicators';
import type { LevelsSnapshot } from '../types/levels';
import type { RuleResult, Signal } from '../types/signal';
import type { EvaluationInput, EvaluationResult } from './evaluate';
import { failedRequired, fmt, rule } from './rule';

/** Absorbs floating-point noise when a value sits exactly on the limit. */
const EPSILON = 1e-9;

export interface Room {
  /** Price distance the stock can realistically still move; never negative. */
  distance: number;
  /** The next real level ahead, if any. */
  level?: number;
  /** What is left of the usual daily move from the entry. */
  dailyMoveLeft: number;
}

/**
 * How far the price can realistically still go: to the next real level
 * (previous day's high/low, daily swing highs/lows), or to the end of the
 * usual daily move counted from today's opposite extreme, whichever is nearer.
 */
export function roomAhead(
  signal: Pick<Signal, 'side' | 'entry'>,
  levels: LevelsSnapshot,
  window: readonly IndicatorSnapshot[],
  config: RulesConfig = rules,
): Room {
  const dir = directionOf(signal.side);
  const { entry } = signal;
  const reached = (config.room.levelReachedPct / 100) * entry;
  const ahead = [
    levels.pdh,
    levels.pdl,
    ...levels.swingHighs,
    ...levels.swingLows,
  ].filter((level) => dir.distance(level, entry) >= reached - EPSILON);
  const level = ahead.length > 0 ? dir.worst(...ahead) : undefined;
  // The extreme behind the trade: the low so far for a buy.
  const start = dir.worst(entry, ...window.map((s) => dir.adverse(s)));
  const dailyMoveLeft = Math.max(
    0,
    dir.distance(dir.shift(start, levels.atrDaily), entry),
  );
  return {
    distance:
      level === undefined
        ? dailyMoveLeft
        : Math.min(dailyMoveLeft, dir.distance(level, entry)),
    ...(level === undefined ? {} : { level }),
    dailyMoveLeft,
  };
}

/** The largest order the risk limits allow for this signal on a free account. */
function plannedQuantity(signal: Signal): number {
  const risk = Math.abs(signal.entry - signal.stopLoss);
  const multiplier = Math.min(1, Math.max(0, signal.sizeMultiplier));
  const { capital, maxPositionValuePct, riskPerTradePct } = riskConfig;
  const quantity = Math.floor(
    Math.min(
      (capital * maxPositionValuePct * multiplier) / signal.entry,
      (capital * riskPerTradePct * multiplier) / risk,
    ),
  );
  return Number.isFinite(quantity) ? Math.max(0, quantity) : 0;
}

export interface PlannedProfit {
  quantity: number;
  gross: number;
  charges: number;
  slippage: number;
  net: number;
}

/**
 * Rupees the trade makes if it goes to plan: part sold at T1 and the rest at
 * T2, but no target counts beyond the room, minus charges and slippage.
 */
export function plannedProfit(
  signal: Signal,
  room: number,
  config: RulesConfig = rules,
): PlannedProfit {
  const dir = directionOf(signal.side);
  const quantity = plannedQuantity(signal);
  const atT1 = Math.floor(quantity * config.targets.t1ExitFrac);
  const reach = (target: number) =>
    Math.min(room, dir.distance(target, signal.entry));
  const gross = atT1 * reach(signal.t1) + (quantity - atT1) * reach(signal.t2);
  const entryValue = quantity * signal.entry;
  const exitValue = entryValue + dir.sign * gross;
  const [buy, sell] =
    signal.side === 'BUY' ? [entryValue, exitValue] : [exitValue, entryValue];
  const charges = computeCharges(
    buy,
    sell,
    ratesFor(istDate(signal.createdAt)),
  ).total;
  const slippage = (config.plannedProfit.slippagePct / 100) * entryValue;
  return {
    quantity,
    gross,
    charges,
    slippage,
    net: gross - charges - slippage,
  };
}

function roomRule(signal: Signal, room: Room, config: RulesConfig): RuleResult {
  const pct = (distance: number) => (distance / signal.entry) * 100;
  const smallest = minimumMove(ratesFor(istDate(signal.createdAt))).targetPct;
  const byStop = config.room.minStopMultiple * pct(signal.riskPerShare);
  const needed = Math.max(smallest, byStop);
  return rule(
    'ROOM',
    pct(room.distance) >= needed - EPSILON,
    `room ${fmt(pct(room.distance))}% (next level ${
      room.level === undefined ? 'none' : fmt(room.level)
    }, usual daily move left ${fmt(pct(room.dailyMoveLeft))}%); needs ${fmt(
      needed,
    )}%`,
  );
}

function profitRule(
  signal: Signal,
  room: Room,
  config: RulesConfig,
): RuleResult {
  const plan = plannedProfit(signal, room.distance, config);
  const { minRupees } = config.plannedProfit;
  return rule(
    'MIN_PROFIT',
    plan.net >= minRupees - EPSILON,
    `planned ₹${plan.net.toFixed(2)} for ${
      plan.quantity
    } shares (₹${plan.gross.toFixed(2)} - charges ₹${plan.charges.toFixed(
      2,
    )} - slippage ₹${plan.slippage.toFixed(2)}); needs ₹${minRupees}`,
  );
}

/**
 * COST_MULTIPLE: the gain at the final target against everything the round
 * trip costs, at the size the risk limits allow.
 */
function costRule(signal: Signal, config: RulesConfig): RuleResult {
  const { minMultiple, slippagePct } = config.costFilter;
  const id = 'COST_MULTIPLE';
  const quantity = plannedQuantity(signal);
  if (quantity === 0) return rule(id, false, 'no quantity to plan with');
  const dir = directionOf(signal.side);
  const entryValue = quantity * signal.entry;
  const exitValue = quantity * signal.t2;
  const [buy, sell] =
    signal.side === 'BUY' ? [entryValue, exitValue] : [exitValue, entryValue];
  try {
    const c = computeCharges(buy, sell, ratesFor(istDate(signal.createdAt)));
    const slippage = (slippagePct / 100) * entryValue;
    const cost = c.total + slippage;
    const gain = quantity * dir.distance(signal.t2, signal.entry);
    const rupees = (x: number) => `₹${x.toFixed(2)}`;
    return rule(
      id,
      gain >= minMultiple * cost - EPSILON,
      `target gain ${rupees(gain)} = ${(gain / cost).toFixed(
        2,
      )}x the cost ${rupees(cost)} for ${quantity} shares (brokerage ${rupees(
        c.brokerage,
      )}, STT ${rupees(c.stt)}, GST ${rupees(c.gst)}, other charges ${rupees(
        c.exchangeTxn + c.sebiFee + c.stampDuty,
      )}, slippage ${rupees(slippage)}); needs ${minMultiple}x`,
    );
  } catch (error) {
    // Without charge rates the cost is unknown: no trade.
    if (!(error instanceof MissingCostRatesError)) throw error;
    return rule(id, false, error.message);
  }
}

/** Where a stock stands in today's latest ranking. */
export interface RankPlace {
  rank: number;
  of: number;
}

/**
 * The optional checks on a finished signal: day rank, cost multiple,
 * room and planned profit. Each has its own switch in rules.ts and all are off by default, in
 * which case `result` is returned unchanged. They can only turn a signal into
 * a skip, never the other way round, and the risk manager still decides.
 */
export function checkTradePlan(
  result: EvaluationResult,
  input: Pick<EvaluationInput, 'levels' | 'window'>,
  place: RankPlace | undefined,
  config: RulesConfig = rules,
): EvaluationResult {
  const { signal, evaluation } = result;
  if (!signal) return result;
  const checks: RuleResult[] = [];
  if (config.dayRank.enabled) {
    checks.push(
      rule(
        'DAY_RANK',
        place === undefined || place.rank <= config.dayRank.top,
        place === undefined
          ? 'stocks not ranked yet'
          : `rank ${place.rank} of ${place.of}, the first ${config.dayRank.top} may trade`,
      ),
    );
  }
  if (config.costFilter.enabled) checks.push(costRule(signal, config));
  if (config.room.enabled || config.plannedProfit.enabled) {
    checks.push(...moneyChecks(signal, input, config));
  }
  if (checks.length === 0) return result;

  const failed = failedRequired(checks);
  const results = [...evaluation.results, ...checks];
  if (failed.length === 0) {
    return {
      ...result,
      evaluation: { ...evaluation, results },
      signal: { ...signal, rules: [...signal.rules, ...checks] },
    };
  }
  return {
    evaluation: {
      ...evaluation,
      layer: 4,
      results,
      outcome: 'SKIPPED',
      reason: `trade plan failed: ${failed.map((r) => r.id).join(',')}`,
    },
  };
}

function moneyChecks(
  signal: Signal,
  input: Pick<EvaluationInput, 'levels' | 'window'>,
  config: RulesConfig,
): RuleResult[] {
  const ids = [
    ...(config.room.enabled ? ['ROOM'] : []),
    ...(config.plannedProfit.enabled ? ['MIN_PROFIT'] : []),
  ];
  if (!input.levels) return ids.map((id) => rule(id, false, 'levels missing'));
  const room = roomAhead(signal, input.levels, input.window, config);
  try {
    return [
      ...(config.room.enabled ? [roomRule(signal, room, config)] : []),
      ...(config.plannedProfit.enabled
        ? [profitRule(signal, room, config)]
        : []),
    ];
  } catch (error) {
    // Without charge rates neither check can be done: no trade.
    if (!(error instanceof MissingCostRatesError)) throw error;
    return ids.map((id) => rule(id, false, error.message));
  }
}
