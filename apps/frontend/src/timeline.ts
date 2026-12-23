import type { Candle, MarkerKind, StockTimeline, TimelineEvent } from './api';

/** Funnel stages in order, as the backend names them. */
export const FUNNEL = [
  ['evaluated', 'Checked'],
  ['passedGates', 'Gates open'],
  ['regimeOk', 'Regime OK'],
  ['biasOk', 'Direction OK'],
  ['setupFired', 'Setup fired'],
  ['signals', 'Signal'],
  ['approved', 'Risk OK'],
  ['filled', 'Entered'],
  ['closed', 'Closed'],
] as const;

export const MARKER_LEGEND: ReadonlyArray<readonly [MarkerKind, string]> = [
  ['bias', 'Direction change'],
  ['near_miss', 'Near miss'],
  ['signal', 'Signal'],
  ['signal_rejected', 'Signal rejected'],
  ['entry', 'Entry'],
  ['exit', 'Exit'],
  ['stop', 'Stop moved'],
  ['news', 'News'],
];

const MINUTES = { '5m': 5, '15m': 15 } as const;
export type Timeframe = keyof typeof MINUTES;

/** Start of the candle of `timeframe` that `iso` falls in (epoch ms). */
export function bucketStart(iso: string, timeframe: Timeframe): number {
  const size = MINUTES[timeframe] * 60_000;
  return Math.floor(new Date(iso).getTime() / size) * size;
}

/**
 * Index of the chart candle an instant belongs to: its own candle, or the
 * last earlier one when the chart has a gap there. -1 before the first.
 */
export function candleIndex(iso: string, candles: readonly Candle[], timeframe: Timeframe): number {
  const target = bucketStart(iso, timeframe);
  let found = -1;
  for (let i = 0; i < candles.length; i += 1) {
    const start = new Date(candles[i].start).getTime();
    if (start > target) break;
    found = i;
  }
  return found;
}

export interface PlacedMarker {
  event: TimelineEvent;
  kind: MarkerKind;
  index: number;
  /** Several markers on one candle are stacked: 0, 1, 2... */
  slot: number;
}

/** Markers that land on the shown candles, stacked when they share one. */
export function placeMarkers(
  events: readonly TimelineEvent[],
  candles: readonly Candle[],
  timeframe: Timeframe,
): PlacedMarker[] {
  const used = new Map<number, number>();
  const placed: PlacedMarker[] = [];
  for (const event of events) {
    if (!event.marker) continue;
    const index = candleIndex(event.candle, candles, timeframe);
    if (index < 0) continue;
    const slot = used.get(index) ?? 0;
    used.set(index, slot + 1);
    placed.push({ event, kind: event.marker, index, slot });
  }
  return placed;
}

/** Candle index range [from, to] covering two instants (to = last candle if open). */
export function span(
  from: string,
  to: string | undefined,
  candles: readonly Candle[],
  timeframe: Timeframe,
): [number, number] | undefined {
  const start = candleIndex(from, candles, timeframe);
  if (start < 0) return undefined;
  const end = to ? candleIndex(to, candles, timeframe) : candles.length - 1;
  return [start, Math.max(start, end)];
}

/** Prices the chart must show besides the candles (position levels, marker prices). */
export function overlayPrices(timeline: StockTimeline | undefined): number[] {
  if (!timeline) return [];
  const prices: number[] = [];
  for (const p of timeline.overlays.positions) prices.push(p.entry, p.stop, p.t1);
  for (const e of timeline.events) if (e.marker && e.price !== undefined) prices.push(e.price);
  return prices;
}

const istDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
});
const istClock = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false,
});

/** Today's date in IST as YYYY-MM-DD. */
export const istToday = (now: Date = new Date()): string => istDate.format(now);

/** "09:30" or "09:30–10:10" for merged checks. */
export function clockRange(event: TimelineEvent): string {
  const from = istClock.format(new Date(event.at));
  if (!event.until) return from;
  const to = istClock.format(new Date(event.until));
  return to === from ? from : `${from}–${to}`;
}
