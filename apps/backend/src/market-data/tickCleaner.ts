import type { NormalizedTick } from '../types/tick';

export type DropReason = 'invalid' | 'duplicate' | 'out_of_order';

export type CleanResult =
  | { ok: true; tick: NormalizedTick; volumeDelta: number }
  | { ok: false; reason: DropReason };

interface SymbolState {
  lastTs: number;
  lastCumVolume: number;
  /** Keys `(cumVolume, price)` already accepted for `lastTs`. */
  keysAtLastTs: Set<string>;
}

const keyOf = (tick: NormalizedTick): string =>
  `${tick.cumVolume}:${tick.price}`;

/**
 * Cleans a normalised tick stream: drops invalid, duplicate and out-of-order
 * ticks, and converts cumulative day volume into per-tick volume deltas.
 *
 * A duplicate is a re-delivery of the same `(timestamp, volume, price)`. The
 * same second and volume with a different price is kept: Kite's volume field
 * can lag the last price, and dropping it would lose a real price move.
 *
 * The first tick of a symbol only sets the volume baseline (delta 0). Ticks
 * seen before the session open still move the baseline, so the opening
 * trades land in the first candle. A cumulative volume that decreases on a
 * later timestamp is a reset: it becomes the new baseline and adds nothing.
 */
export class TickCleaner {
  private readonly states = new Map<string, SymbolState>();

  clean(tick: NormalizedTick): CleanResult {
    if (!isValid(tick)) return { ok: false, reason: 'invalid' };

    const ts = tick.ts.getTime();
    const state = this.states.get(tick.symbol);
    if (!state) {
      this.states.set(tick.symbol, {
        lastTs: ts,
        lastCumVolume: tick.cumVolume,
        keysAtLastTs: new Set([keyOf(tick)]),
      });
      return { ok: true, tick, volumeDelta: 0 };
    }

    if (ts < state.lastTs) return { ok: false, reason: 'out_of_order' };

    if (ts === state.lastTs) {
      if (state.keysAtLastTs.has(keyOf(tick))) {
        return { ok: false, reason: 'duplicate' };
      }
      // Same second but lower volume: arrived out of order within the second.
      if (tick.cumVolume < state.lastCumVolume) {
        return { ok: false, reason: 'out_of_order' };
      }
      state.keysAtLastTs.add(keyOf(tick));
    } else {
      state.lastTs = ts;
      state.keysAtLastTs = new Set([keyOf(tick)]);
    }

    const volumeDelta = Math.max(0, tick.cumVolume - state.lastCumVolume);
    state.lastCumVolume = tick.cumVolume;
    return { ok: true, tick, volumeDelta };
  }

  reset(): void {
    this.states.clear();
  }
}

function isValid(tick: NormalizedTick): boolean {
  return (
    Number.isFinite(tick.ts.getTime()) &&
    Number.isFinite(tick.price) &&
    tick.price > 0 &&
    Number.isFinite(tick.cumVolume) &&
    tick.cumVolume >= 0
  );
}
