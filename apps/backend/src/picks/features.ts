import {
  FEATURES,
  type FeatureName,
  type PriceBook,
  type ShareHistory,
} from './types';

const LONGEST = 250;

/** Last known close at or before `at`, at most five sessions back. */
function closeAt(s: ShareHistory, at: number): number {
  for (let i = at; i >= 0 && i > at - 6; i -= 1) {
    if (Number.isFinite(s.close[i])) return s.close[i];
  }
  return NaN;
}

function highest(s: ShareHistory, at: number, sessions: number): number {
  let top = -Infinity;
  for (let i = Math.max(0, at - sessions + 1); i <= at; i += 1) {
    if (s.high[i] > top) top = s.high[i];
  }
  return top;
}

function mean(values: Float64Array, from: number, to: number): number {
  let sum = 0;
  let count = 0;
  for (let i = Math.max(0, from); i <= to; i += 1) {
    if (Number.isFinite(values[i])) {
      sum += values[i];
      count += 1;
    }
  }
  return count === 0 ? NaN : sum / count;
}

type Raw = Record<
  Exclude<FeatureName, 'industry5' | 'move5InRegime' | 'strengthInRegime'>,
  number
>;

/** What the prices of one share say after the close of session `at`. */
function rawFeatures(s: ShareHistory, at: number): Raw | undefined {
  const close = s.close[at];
  const atr = s.atr[at];
  if (!(close > 0) || !(atr > 0) || at < LONGEST) return undefined;
  const range = s.high[at] - s.low[at];
  const raw: Raw = {
    move1: (close - closeAt(s, at - 1)) / atr,
    move5: (close - closeAt(s, at - 5)) / atr,
    move20: (close - closeAt(s, at - 20)) / atr,
    strength126: closeAt(s, at - 5) / closeAt(s, at - 131) - 1,
    above50: (close - mean(s.close, at - 49, at)) / atr,
    closeInRange: range > 0 ? (close - s.low[at]) / range : 0.5,
    volume: s.turnover[at] / mean(s.turnover, at - 20, at - 1),
    fromHigh20: (close - highest(s, at, 20)) / atr,
    fromHigh250: (close - highest(s, at, LONGEST)) / atr,
    dailyRange: atr / close,
  };
  return Object.values(raw).every(Number.isFinite) ? raw : undefined;
}

/** Ranks to -1..+1; equal values share a rank. */
export function rankToUnit(values: readonly number[]): number[] {
  const order = values.map((_, i) => i).sort((a, b) => values[a] - values[b]);
  const out = new Array<number>(values.length).fill(0);
  if (values.length < 2) return out;
  for (let i = 0; i < order.length; ) {
    let j = i;
    while (j + 1 < order.length && values[order[j + 1]] === values[order[i]]) {
      j += 1;
    }
    const unit = (i + j) / (order.length - 1) - 1;
    for (let k = i; k <= j; k += 1) out[order[k]] = unit;
    i = j + 1;
  }
  return out;
}

export interface FeatureRow {
  share: ShareHistory;
  /** In the order of FEATURES. */
  x: Float64Array;
}

/** One row per share of the pool, using nothing after session `at`. */
export function featureRows(
  book: PriceBook,
  pool: readonly ShareHistory[],
  at: number,
): FeatureRow[] {
  const known: { share: ShareHistory; raw: Raw }[] = [];
  for (const share of pool) {
    const raw = rawFeatures(share, at);
    if (raw) known.push({ share, raw });
  }
  const groups = new Map<string, { sum: number; count: number }>();
  const groupOf = (s: ShareHistory) => book.industry.get(s.symbol) ?? '';
  for (const { share, raw } of known) {
    const g = groups.get(groupOf(share)) ?? { sum: 0, count: 0 };
    g.sum += raw.move5;
    g.count += 1;
    groups.set(groupOf(share), g);
  }
  const overall =
    known.reduce((a, k) => a + k.raw.move5, 0) / Math.max(1, known.length);
  const industry = known.map(({ share }) => {
    const name = groupOf(share);
    const g = groups.get(name);
    return name && g ? g.sum / g.count : overall;
  });
  const columns = {} as Record<FeatureName, number[]>;
  for (const name of FEATURES) {
    if (name === 'industry5') columns[name] = rankToUnit(industry);
    else if (name !== 'move5InRegime' && name !== 'strengthInRegime') {
      columns[name] = rankToUnit(known.map((k) => k.raw[name]));
    }
  }
  const regime = book.regime[at];
  columns.move5InRegime = columns.move5.map((v) => v * regime);
  columns.strengthInRegime = columns.strength126.map((v) => v * regime);
  return known.map(({ share }, i) => ({
    share,
    x: Float64Array.from(FEATURES, (name) => columns[name][i]),
  }));
}
