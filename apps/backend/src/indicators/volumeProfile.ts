import { istDate } from '../clock/ist';
import type { Candle } from '../types/candle';

const slotFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** "11:40": the IST time a candle starts at, which names its slot. */
export const slotOf = (start: Date): string => slotFormat.format(start);

export interface SlotVolume {
  /** Median volume of this slot over the sessions that have it. */
  median: number;
  /** How many sessions the median is taken over. */
  sessions: number;
}

/**
 * Usual volume per time slot, from previous sessions only (never the day
 * being traded). The median keeps one news or expiry day from inflating it.
 */
export class VolumeProfile {
  static readonly EMPTY = new VolumeProfile(new Map());

  private constructor(
    private readonly slots: ReadonlyMap<string, SlotVolume>,
  ) {}

  /**
   * Builds the profile from candles of one timeframe. Keeps the latest
   * `sessions` trading days before `beforeDate`; dirty candles and candles
   * without volume are left out.
   */
  static build(
    candles: readonly Candle[],
    beforeDate: string,
    sessions: number,
  ): VolumeProfile {
    const days = [
      ...new Set(
        candles.map((c) => istDate(c.start)).filter((d) => d < beforeDate),
      ),
    ]
      .sort()
      .slice(-sessions);
    const wanted = new Set(days);
    const bySlot = new Map<string, number[]>();
    for (const c of candles) {
      if (!wanted.has(istDate(c.start)) || c.dirty || !(c.volume > 0)) continue;
      const slot = slotOf(c.start);
      bySlot.set(slot, [...(bySlot.get(slot) ?? []), c.volume]);
    }
    const slots = new Map<string, SlotVolume>();
    for (const [slot, volumes] of bySlot) {
      const sorted = [...volumes].sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      const median =
        sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
      slots.set(slot, { median, sessions: sorted.length });
    }
    return new VolumeProfile(slots);
  }

  forSlot(start: Date): SlotVolume | undefined {
    return this.slots.get(slotOf(start));
  }
}
