import type { CostRates } from '../config/costs';
import { executionConfig, type ExecutionConfig } from '../config/execution';
import { rules, type RulesConfig } from '../config/rules';
import { computeCharges } from '../shared/charges';
import { hasFixedExits } from '../shared/exitPlan';
import { directionOf, type Direction } from '../shared/direction';
import type { Side } from '../types/core';
import type { ExitReason, PositionState } from '../types/order';
import type { Signal } from '../types/signal';
import { roundToTick } from '../signal-engine/tick';

export interface PositionCtx {
  signalId: string;
  /**
   * Practice trades and trades with a single target (`biggerMoves`): only the
   * stop, targets, breakeven move, news and square-off close them; no VWAP
   * exit, time stop or trailing.
   */
  fixedExits: boolean;
  symbol: string;
  side: Side;
  state: PositionState;
  plannedQty: number;
  /** Total entry quantity filled so far. */
  entryQty: number;
  /** Quantity still open. */
  openQty: number;
  /** Average entry price. */
  entryPrice: number;
  /** The protective stop trigger the broker should hold. */
  stop: number;
  t1: number;
  t2: number;
  /** Risk per share at entry; the unit of R for time-stop checks. */
  riskPerShare: number;
  tickSize: number;
  /** Charge rates of the trade date, for the breakeven stop. */
  costRates: CostRates;
  /** The entry order is still live (and must be cancelled on an exit). */
  entryWorking: boolean;
  t1Done: boolean;
  /** `nextLevel`: the target was reached; the 5m close decides. */
  targetTouched?: boolean;
  /** An exit order is in flight; further exit triggers are ignored. */
  exiting: ExitReason | undefined;
  candlesOpen: number;
  realizedPnl: number;
  lastPrice: number | undefined;
  /** M9: a candle that stalled at a level, waiting for the next close. */
  stall: { level: number; low: number } | undefined;
  exitReason?: ExitReason;
  exitPrice?: number;
}

export interface CandleInfo {
  close: number;
  high: number;
  low: number;
  vwap: number;
  ema9: number;
  atr5: number;
  /** Lows / highs of the last `trailCandles` closed candles, newest last. */
  recentLows: readonly number[];
  recentHighs: readonly number[];
  /** Price levels (zones) of the day. */
  zones: readonly number[];
  open?: number;
  /** Volume against usual for this candle, as the entry rules read it. */
  volRatio?: number;
  /** Prices of the levels ahead of the entry, nearest first (`nextLevel`). */
  levels?: readonly number[];
}

export type PositionEvent =
  | { type: 'ENTRY_FILL'; qty: number; price: number }
  | { type: 'ENTRY_CLOSED' }
  | { type: 'TICK'; price: number }
  | { type: 'CANDLE'; candle: CandleInfo }
  | { type: 'STOP_FILLED'; qty: number; price: number }
  | { type: 'EXIT_FILL'; qty: number; price: number; reason: ExitReason }
  | { type: 'NEWS'; sentiment: number }
  | { type: 'KILL_SWITCH' }
  | { type: 'SQUARE_OFF' }
  | { type: 'STOP_FAILED' }
  /** An exit order could not be placed; allow the exit to be requested again. */
  | { type: 'EXIT_FAILED'; reason: ExitReason };

export type PositionAction =
  | { type: 'PLACE_STOP'; qty: number; trigger: number }
  | { type: 'MODIFY_STOP'; qty: number; trigger: number }
  | { type: 'EXIT'; qty: number; reason: ExitReason }
  | { type: 'CANCEL_ENTRY' };

export interface Step {
  ctx: PositionCtx;
  actions: PositionAction[];
}

/** A new position waiting for its entry order to fill. */
export function newPosition(
  signal: Signal,
  quantity: number,
  tickSize: number,
  costRates: CostRates,
): PositionCtx {
  return {
    signalId: signal.id,
    fixedExits: hasFixedExits(signal),
    symbol: signal.symbol,
    side: signal.side,
    state: 'ENTRY_PENDING',
    plannedQty: quantity,
    entryQty: 0,
    openQty: 0,
    entryPrice: 0,
    stop: signal.stopLoss,
    t1: signal.t1,
    t2: signal.t2,
    riskPerShare: signal.riskPerShare,
    tickSize,
    costRates,
    entryWorking: true,
    t1Done: false,
    exiting: undefined,
    candlesOpen: 0,
    realizedPnl: 0,
    lastPrice: undefined,
    stall: undefined,
  };
}

/** Absorbs floating-point noise when a price sits exactly on a threshold. */
const EPSILON = 1e-9;

const isOpen = (ctx: PositionCtx): boolean =>
  ctx.state === 'OPEN_FULL' || ctx.state === 'OPEN_HALF_BE';

/** Realized plus unrealized profit of the position. */
export function pnlOf(ctx: PositionCtx): {
  realized: number;
  unrealized: number;
} {
  const dir = directionOf(ctx.side);
  const unrealized =
    ctx.lastPrice === undefined || ctx.openQty === 0
      ? 0
      : dir.distance(ctx.lastPrice, ctx.entryPrice) * ctx.openQty;
  return { realized: ctx.realizedPnl, unrealized };
}

/**
 * Position management as a pure state machine: `(state, event) -> (state,
 * actions)`. It decides; the executor performs the actions against the broker.
 *
 *   ENTRY_PENDING -fill-> OPEN_FULL -T1-> OPEN_HALF_BE -> CLOSED
 *        |                   |                |
 *        +-expired-> CANCELLED  stop/VWAP/time  trail stop/VWAP/target
 *
 * Exits follow the priority of rules section 10: the broker stop, 15:15
 * square-off, kill switch, targets (T2 before T1 when both are reached),
 * then candle exits (VWAP lost, time stop), adverse news, and trailing.
 * The stop only ever moves in the trade's favour (S7, M10).
 */
export function step(
  ctx: PositionCtx,
  event: PositionEvent,
  config: RulesConfig = rules,
  execution: ExecutionConfig = executionConfig,
): Step {
  const dir = directionOf(ctx.side);
  switch (event.type) {
    case 'ENTRY_FILL':
      return onEntryFill(ctx, event.qty, event.price);
    case 'ENTRY_CLOSED':
      return {
        ctx: {
          ...ctx,
          entryWorking: false,
          state: ctx.entryQty === 0 ? 'CANCELLED' : ctx.state,
        },
        actions: [],
      };
    case 'TICK':
      return onTick(ctx, dir, event.price, config, execution);
    case 'CANDLE':
      return onCandle(ctx, dir, event.candle, config);
    case 'NEWS':
      return dir.sign * event.sentiment <= -config.manage.newsExitScore
        ? exit(ctx, 'NEWS')
        : { ctx, actions: [] };
    case 'KILL_SWITCH':
      return exitOrCancel(ctx, 'KILL_SWITCH');
    case 'SQUARE_OFF':
      return exitOrCancel(ctx, 'SQUARE_OFF');
    case 'STOP_FAILED':
      return exit(ctx, 'UNPROTECTED');
    case 'EXIT_FAILED':
      return {
        ctx: {
          ...ctx,
          exiting: undefined,
          t1Done: event.reason === 'T1' ? false : ctx.t1Done,
        },
        actions: [],
      };
    case 'STOP_FILLED':
      return onClosingFill(ctx, dir, event.qty, event.price, 'STOP');
    case 'EXIT_FILL':
      return event.reason === 'T1'
        ? onPartialExitFill(ctx, dir, event.qty, event.price, execution)
        : onClosingFill(ctx, dir, event.qty, event.price, event.reason);
  }
}

function onEntryFill(ctx: PositionCtx, qty: number, price: number): Step {
  if (ctx.state !== 'ENTRY_PENDING' && ctx.state !== 'OPEN_FULL') {
    return { ctx, actions: [] };
  }
  const entryQty = ctx.entryQty + qty;
  const next: PositionCtx = {
    ...ctx,
    state: 'OPEN_FULL',
    entryQty,
    openQty: ctx.openQty + qty,
    entryPrice: (ctx.entryPrice * ctx.entryQty + price * qty) / entryQty,
  };
  const first = ctx.state === 'ENTRY_PENDING';
  const actions: PositionAction[] = [
    first
      ? { type: 'PLACE_STOP', qty: next.openQty, trigger: next.stop }
      : { type: 'MODIFY_STOP', qty: next.openQty, trigger: next.stop },
  ];
  // An exit was already requested (kill switch / square-off): the late fill
  // must be closed too.
  if (ctx.exiting) actions.push({ type: 'EXIT', qty, reason: ctx.exiting });
  return { ctx: next, actions };
}

function reached(dir: Direction, price: number, level: number): boolean {
  return dir.distance(price, level) >= 0;
}

function onTick(
  ctx: PositionCtx,
  dir: Direction,
  price: number,
  config: RulesConfig,
  execution: ExecutionConfig,
): Step {
  const next = { ...ctx, lastPrice: price };
  if (!isOpen(next) || next.exiting) return { ctx: next, actions: [] };

  if (reached(dir, price, next.t2)) {
    if (!config.nextLevel.enabled || !hasSingleTarget(next)) {
      return exit(next, 'TARGET');
    }
    if (next.targetTouched) return { ctx: next, actions: [] };
    return raiseStop(
      { ...next, targetTouched: true },
      dir,
      dir.back(next.t2, (config.nextLevel.lockPct / 100) * next.t2),
      price,
    );
  }

  if (
    next.state === 'OPEN_FULL' &&
    !next.t1Done &&
    reached(dir, price, next.t1)
  ) {
    const qty = Math.floor(next.openQty * config.targets.t1ExitFrac);
    if (qty >= 1) {
      return {
        ctx: { ...next, t1Done: true },
        actions: [{ type: 'EXIT', qty, reason: 'T1' }],
      };
    }
    // One share cannot be split: skip the partial, still lock in breakeven.
    return moveToBreakeven(
      { ...next, t1Done: true, state: 'OPEN_HALF_BE' },
      dir,
      execution,
    );
  }
  return { ctx: next, actions: [] };
}

function onCandle(
  ctx: PositionCtx,
  dir: Direction,
  candle: CandleInfo,
  config: RulesConfig,
): Step {
  if (!isOpen(ctx) || ctx.exiting) return { ctx, actions: [] };
  const aged: PositionCtx = {
    ...ctx,
    candlesOpen: ctx.candlesOpen + 1,
    lastPrice: candle.close,
  };
  const single = hasSingleTarget(aged);
  // Practice trades keep only their stop and targets.
  if (aged.fixedExits && !single) return { ctx: aged, actions: [] };
  if (isHeavyAgainst(dir, candle, config)) return exit(aged, 'VOLUME');
  if (single) {
    return config.nextLevel.enabled
      ? followLevels(aged, dir, candle, config)
      : { ctx: aged, actions: [] };
  }
  const m = config.manage;

  // M5: the close is beyond VWAP against the trade by more than 0.2 ATR5.
  if (
    dir.distance(candle.close, candle.vwap) <
    -m.vwapExitAtr * candle.atr5 - EPSILON
  ) {
    return exit(aged, 'VWAP_LOST');
  }
  // M6: no momentum after 12 candles (only before T1 was reached).
  if (aged.state === 'OPEN_FULL') {
    const r =
      aged.riskPerShare > 0
        ? dir.distance(candle.close, aged.entryPrice) / aged.riskPerShare
        : 0;
    if (aged.candlesOpen >= m.timeStopCandles && r < m.timeStopMinR) {
      return exit(aged, 'TIME_STOP');
    }
    return { ctx: aged, actions: [] };
  }
  return manageStop(aged, dir, candle, config);
}

const hasSingleTarget = (ctx: PositionCtx): boolean => ctx.t1 === ctx.t2;

/** `volumeExit`: a heavy, solid candle closed against the trade, beyond the one before. */
function isHeavyAgainst(
  dir: Direction,
  candle: CandleInfo,
  config: RulesConfig,
): boolean {
  const { enabled, minVolRatio, minBodyPct } = config.volumeExit;
  const { open, close, high, low, volRatio } = candle;
  const extremes = dir.sign === 1 ? candle.recentLows : candle.recentHighs;
  const before = extremes[extremes.length - 2];
  if (!enabled || open === undefined || volRatio === undefined) return false;
  if (before === undefined) return false;
  return (
    volRatio >= minVolRatio &&
    dir.beyond(open, close) &&
    Math.abs(close - open) >= minBodyPct * (high - low) &&
    dir.beyond(before, close)
  );
}

/**
 * `nextLevel`: after a strong 5m close beyond a level the stop follows behind
 * it, and a reached target moves on to the next level. A reached target
 * without such a close takes the profit.
 */
function followLevels(
  ctx: PositionCtx,
  dir: Direction,
  candle: CandleInfo,
  config: RulesConfig,
): Step {
  const n = config.nextLevel;
  const { close } = candle;
  const levels = candle.levels ?? [];
  const strong = (candle.volRatio ?? 0) >= n.minVolRatio;
  const broken = strong ? levels.filter((l) => dir.beyond(close, l)) : [];
  let next: PositionCtx = { ...ctx, targetTouched: false };
  if (ctx.targetTouched || reached(dir, close, ctx.t2)) {
    // The target sits just before its level, so that level must be broken.
    const goal = levels.find((l) => reached(dir, l, ctx.t2));
    const target = levels
      .map((l) => dir.back(l, (n.beforeLevelPct / 100) * l))
      .find((t) => dir.distance(t, close) >= (n.minNextPct / 100) * close);
    if (goal === undefined || !broken.includes(goal) || target === undefined) {
      return exit(ctx, 'TARGET');
    }
    const t2 = roundToTick(target, ctx.tickSize);
    next = { ...next, t1: t2, t2 };
  }
  if (broken.length === 0) return { ctx: next, actions: [] };
  const last = dir.best(...broken);
  return raiseStop(
    next,
    dir,
    dir.back(last, (n.stopBehindPct / 100) * last),
    close,
  );
}

/** Moves the stop to `proposed` if that is better and still behind `price`. */
function raiseStop(
  ctx: PositionCtx,
  dir: Direction,
  proposed: number,
  price: number,
): Step {
  const stop = roundToTick(proposed, ctx.tickSize);
  if (!dir.beyond(stop, ctx.stop) || !dir.beyond(price, stop)) {
    return { ctx, actions: [] };
  }
  return {
    ctx: { ...ctx, stop },
    actions: [{ type: 'MODIFY_STOP', qty: ctx.openQty, trigger: stop }],
  };
}

/** M8 trailing and M9 stall handling once T1 is done. */
function manageStop(
  ctx: PositionCtx,
  dir: Direction,
  candle: CandleInfo,
  config: RulesConfig,
): Step {
  const m = config.manage;
  const buffer = Math.max(
    config.stop.bufferAtr * candle.atr5,
    config.stop.bufferTicks * ctx.tickSize,
  );
  const extremes = dir.sign === 1 ? candle.recentLows : candle.recentHighs;
  const candidates = [dir.back(dir.worst(...extremes), buffer)];
  candidates.push(dir.back(candle.ema9, m.trailEmaAtr * candle.atr5));

  // M9: the previous candle stalled at a level and this one closed back below it.
  let stall = ctx.stall;
  if (stall) {
    if (dir.distance(stall.level, candle.close) > 0) candidates.push(stall.low);
    stall = undefined;
  } else {
    const level = levelTouched(ctx, dir, candle);
    if (level !== undefined && dir.distance(level, candle.close) > 0) {
      stall = { level, low: dir.adverse(candle) };
    }
  }

  const proposed = roundToTick(dir.best(ctx.stop, ...candidates), ctx.tickSize);
  const next: PositionCtx = { ...ctx, stall };
  // Never beyond the price (it would trigger at once) and never worse than now.
  if (!dir.beyond(proposed, ctx.stop) || !dir.beyond(candle.close, proposed)) {
    return { ctx: next, actions: [] };
  }
  return {
    ctx: { ...next, stop: proposed },
    actions: [{ type: 'MODIFY_STOP', qty: ctx.openQty, trigger: proposed }],
  };
}

/** The nearest zone ahead of the entry that this candle reached within 0.1 ATR5. */
function levelTouched(
  ctx: PositionCtx,
  dir: Direction,
  candle: CandleInfo,
): number | undefined {
  const reachedLevels = candle.zones.filter(
    (zone) =>
      dir.beyond(zone, ctx.entryPrice) &&
      dir.distance(dir.favourable(candle), zone) >= -0.1 * candle.atr5,
  );
  return reachedLevels.length === 0 ? undefined : dir.worst(...reachedLevels);
}

function moveToBreakeven(
  ctx: PositionCtx,
  dir: Direction,
  execution: ExecutionConfig,
): Step {
  const value = ctx.openQty * ctx.entryPrice;
  const charges = computeCharges(value, value, ctx.costRates).total;
  const offset = Math.min(
    charges / ctx.openQty + execution.breakevenSlippagePct * ctx.entryPrice,
    execution.breakevenMaxT1Frac * dir.distance(ctx.t1, ctx.entryPrice),
  );
  const breakeven = roundToTick(
    dir.shift(ctx.entryPrice, offset),
    ctx.tickSize,
  );
  if (!dir.beyond(breakeven, ctx.stop)) {
    return {
      ctx,
      actions: [{ type: 'MODIFY_STOP', qty: ctx.openQty, trigger: ctx.stop }],
    };
  }
  return {
    ctx: { ...ctx, stop: breakeven },
    actions: [{ type: 'MODIFY_STOP', qty: ctx.openQty, trigger: breakeven }],
  };
}

function onPartialExitFill(
  ctx: PositionCtx,
  dir: Direction,
  qty: number,
  price: number,
  execution: ExecutionConfig,
): Step {
  if (!isOpen(ctx)) return { ctx, actions: [] };
  // A fill can never take more than what is open; one that does closes it.
  if (qty >= ctx.openQty)
    return onClosingFill(ctx, dir, ctx.openQty, price, 'T1');
  const next: PositionCtx = {
    ...ctx,
    openQty: ctx.openQty - qty,
    realizedPnl: ctx.realizedPnl + dir.distance(price, ctx.entryPrice) * qty,
    state: 'OPEN_HALF_BE',
    t1Done: true,
  };
  return moveToBreakeven(next, dir, execution);
}

function onClosingFill(
  ctx: PositionCtx,
  dir: Direction,
  qty: number,
  price: number,
  reason: ExitReason,
): Step {
  if (!isOpen(ctx)) return { ctx, actions: [] };
  const openQty = Math.max(0, ctx.openQty - qty);
  const next: PositionCtx = {
    ...ctx,
    openQty,
    realizedPnl: ctx.realizedPnl + dir.distance(price, ctx.entryPrice) * qty,
    exitPrice: price,
    ...(openQty === 0
      ? {
          state: 'CLOSED' as const,
          exitReason: ctx.exiting ?? reason,
          exiting: undefined,
        }
      : {}),
  };
  const cancelEntry = openQty === 0 && ctx.entryWorking;
  return {
    ctx: cancelEntry ? { ...next, entryWorking: false } : next,
    actions: cancelEntry ? [{ type: 'CANCEL_ENTRY' }] : [],
  };
}

function exit(ctx: PositionCtx, reason: ExitReason): Step {
  if (!isOpen(ctx) || ctx.exiting) return { ctx, actions: [] };
  return {
    ctx: { ...ctx, exiting: reason },
    actions: [{ type: 'EXIT', qty: ctx.openQty, reason }],
  };
}

/** A hard exit: cancel the entry if it is still working, and close what is open. */
function exitOrCancel(ctx: PositionCtx, reason: ExitReason): Step {
  if (ctx.state === 'CLOSED' || ctx.state === 'CANCELLED') {
    return { ctx, actions: [] };
  }
  const actions: PositionAction[] = ctx.entryWorking
    ? [{ type: 'CANCEL_ENTRY' }]
    : [];
  if (isOpen(ctx) && !ctx.exiting) {
    return {
      ctx: { ...ctx, exiting: reason },
      actions: [...actions, { type: 'EXIT', qty: ctx.openQty, reason }],
    };
  }
  if (ctx.state === 'ENTRY_PENDING') {
    // Nothing is open yet; remember the reason so a late fill is closed too.
    return { ctx: { ...ctx, exiting: ctx.exiting ?? reason }, actions };
  }
  return { ctx, actions };
}
