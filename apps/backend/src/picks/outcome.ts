import type { HorizonConfig } from '../config/picks';
import type { Side } from '../types/core';
import type { ShareHistory, TradeResult } from './types';

/** Stop distance in percent of the price. */
export function stopPctOf(
  atr: number,
  price: number,
  cfg: HorizonConfig,
): number {
  const pct = ((cfg.stopAtr * atr) / price) * 100;
  return Math.min(cfg.maxStopPct, Math.max(cfg.minStopPct, pct));
}

/**
 * The pick bought (or shorted) at the open after session `at`. When a day
 * touches both the stop and the target, the stop counts. Undefined when the
 * share did not open, or when its last days are not known yet.
 */
export function playOut(
  s: Pick<ShareHistory, 'open' | 'high' | 'low' | 'close'>,
  at: number,
  side: Side,
  stopPct: number,
  targetPct: number,
  sessions: number,
): TradeResult | undefined {
  const first = at + 1;
  const last = at + sessions;
  const entry = s.open[first];
  if (!(entry > 0)) return undefined;
  const dir = side === 'BUY' ? 1 : -1;
  const move = (price: number) => ((price - entry) / entry) * 100 * dir;
  let latest = 0;
  for (let i = first; i <= last && i < s.close.length; i += 1) {
    if (!Number.isFinite(s.close[i])) continue;
    const opened = move(s.open[i]);
    const worst = move(side === 'BUY' ? s.low[i] : s.high[i]);
    const best = move(side === 'BUY' ? s.high[i] : s.low[i]);
    const days = i - at;
    if (worst <= -stopPct) {
      return {
        outcome: 'STOP',
        movePct: Math.min(-stopPct, opened),
        sessions: days,
      };
    }
    if (best >= targetPct) {
      return {
        outcome: 'TARGET',
        movePct: Math.max(targetPct, opened),
        sessions: days,
      };
    }
    latest = move(s.close[i]);
  }
  if (last >= s.close.length) return undefined;
  return { outcome: 'TIME', movePct: latest, sessions };
}

/**
 * Furthest move in the trade's direction from the next open, with no stop,
 * in percent. Undefined until all sessions are known.
 */
export function bestMove(
  s: Pick<ShareHistory, 'open' | 'high' | 'low'>,
  at: number,
  side: Side,
  sessions: number,
): number | undefined {
  const entry = s.open[at + 1];
  if (!(entry > 0) || at + sessions >= s.open.length) return undefined;
  let best = 0;
  for (let i = at + 1; i <= at + sessions; i += 1) {
    const move = side === 'BUY' ? s.high[i] - entry : entry - s.low[i];
    if (move > best) best = move;
  }
  return (best / entry) * 100;
}
