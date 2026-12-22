import type { DailyCandle } from '../types/candle';

/**
 * Scanner scorecard: after a day, compares the scanner's picks with how the
 * whole universe actually moved, to judge the selection with data.
 *
 * The system trades with the trend, so a good pick is a stock that made a big
 * directional move for its size: |close - open| / ATR14 ("trend ATRs"), best
 * when it moved the same way as Nifty. Pure functions; the CLI reads the DB.
 */

/** One scanner decision for a stock, as stored in the watchlist table. */
export interface ScorecardCandidate {
  symbol: string;
  selected: boolean;
  rank?: number;
  score: number;
  relVolume?: number;
  avgRangePct?: number;
  gapPct?: number;
  newsScore: number;
  sector?: string;
  excludedReason?: string;
  skippedReason?: string;
}

/** What a stock actually did on the day. */
export interface DayOutcome {
  symbol: string;
  movePct: number;
  rangePct: number;
  /** |close - open| in units of the previous 14-day ATR. */
  trendAtr: number;
  /** Moved the same direction as the index (false when the index was flat). */
  withIndex: boolean;
}

export interface ScoredStock extends ScorecardCandidate, DayOutcome {
  /** 1 = biggest trend move of the day in the universe. */
  moverRank: number;
}

export interface FactorCheck {
  factor: 'score' | 'relVolume' | 'absGap' | 'avgRange' | 'absNews';
  /** Spearman rank correlation with trendAtr over eligible stocks (-1..1). */
  correlation: number;
  stocks: number;
}

export interface DayScorecard {
  date: string;
  indexMovePct: number;
  universe: number;
  picks: ScoredStock[];
  /** The top `picks.length` movers, picked or not. */
  topMovers: ScoredStock[];
  /** Picks that are also among the top movers. */
  overlap: number;
  /** Overlap a random pick of the same size would get on average. */
  overlapByChance: number;
  medianTrendAtrPicks: number;
  medianTrendAtrOthers: number;
  picksWithIndexPct: number;
  factors: FactorCheck[];
  /** Stocks without the day's candle or enough history; not scored. */
  missingData: string[];
}

const ATR_DAYS = 14;

const median = (xs: readonly number[]): number => {
  if (xs.length === 0) return Number.NaN;
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/** Average true range of the last `days` candles (each needs the one before). */
export function atr(candles: readonly DailyCandle[], days = ATR_DAYS): number {
  if (candles.length < days + 1) return Number.NaN;
  const recent = candles.slice(-(days + 1));
  let sum = 0;
  for (let i = 1; i < recent.length; i += 1) {
    const { high, low } = recent[i];
    const prevClose = recent[i - 1].close;
    sum += Math.max(
      high - low,
      Math.abs(high - prevClose),
      Math.abs(low - prevClose),
    );
  }
  return sum / days;
}

/**
 * The stock's move on `date`. `daily` is oldest first and must end with the
 * candle of `date`; undefined when that candle or the ATR history is missing.
 */
export function dayOutcome(
  symbol: string,
  date: string,
  daily: readonly DailyCandle[],
  indexMovePct: number,
): DayOutcome | undefined {
  const day = daily[daily.length - 1];
  if (!day || day.tradeDate !== date || day.open <= 0) return undefined;
  const range = atr(daily.slice(0, -1));
  if (!Number.isFinite(range) || range <= 0) return undefined;
  const movePct = ((day.close - day.open) / day.open) * 100;
  return {
    symbol,
    movePct,
    rangePct: ((day.high - day.low) / day.open) * 100,
    trendAtr: Math.abs(day.close - day.open) / range,
    withIndex:
      indexMovePct !== 0 && Math.sign(movePct) === Math.sign(indexMovePct),
  };
}

/** Ranks with ties averaged (for Spearman). */
function ranks(values: readonly number[]): number[] {
  const order = values
    .map((v, i) => [v, i] as const)
    .sort((a, b) => a[0] - b[0]);
  const out = new Array<number>(values.length);
  for (let i = 0; i < order.length; ) {
    let j = i;
    while (j + 1 < order.length && order[j + 1][0] === order[i][0]) j += 1;
    const rank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k += 1) out[order[k][1]] = rank;
    i = j + 1;
  }
  return out;
}

/** Spearman rank correlation; NaN with fewer than 3 pairs or no variance. */
export function spearman(xs: readonly number[], ys: readonly number[]): number {
  if (xs.length !== ys.length || xs.length < 3) return Number.NaN;
  const rx = ranks(xs);
  const ry = ranks(ys);
  const mx = rx.reduce((a, b) => a + b, 0) / rx.length;
  const my = ry.reduce((a, b) => a + b, 0) / ry.length;
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < rx.length; i += 1) {
    num += (rx[i] - mx) * (ry[i] - my);
    dx += (rx[i] - mx) ** 2;
    dy += (ry[i] - my) ** 2;
  }
  return dx === 0 || dy === 0 ? Number.NaN : num / Math.sqrt(dx * dy);
}

const FACTORS: Array<
  [FactorCheck['factor'], (c: ScorecardCandidate) => number | undefined]
> = [
  ['score', (c) => c.score],
  ['relVolume', (c) => c.relVolume],
  ['absGap', (c) => (c.gapPct === undefined ? undefined : Math.abs(c.gapPct))],
  ['avgRange', (c) => c.avgRangePct],
  ['absNews', (c) => Math.abs(c.newsScore)],
];

export function buildScorecard(input: {
  date: string;
  candidates: readonly ScorecardCandidate[];
  daily: ReadonlyMap<string, readonly DailyCandle[]>;
  indexDaily: readonly DailyCandle[];
}): DayScorecard {
  const indexDay = input.indexDaily[input.indexDaily.length - 1];
  if (!indexDay || indexDay.tradeDate !== input.date) {
    throw new Error(`No index daily candle for ${input.date} yet`);
  }
  const indexMovePct = ((indexDay.close - indexDay.open) / indexDay.open) * 100;

  const missingData: string[] = [];
  const scored: Array<ScorecardCandidate & DayOutcome> = [];
  for (const c of input.candidates) {
    const outcome = dayOutcome(
      c.symbol,
      input.date,
      input.daily.get(c.symbol) ?? [],
      indexMovePct,
    );
    if (outcome) scored.push({ ...c, ...outcome });
    else missingData.push(c.symbol);
  }
  const byMove = [...scored].sort(
    (a, b) => b.trendAtr - a.trendAtr || a.symbol.localeCompare(b.symbol),
  );
  const ranked: ScoredStock[] = byMove.map((s, i) => ({
    ...s,
    moverRank: i + 1,
  }));
  const picks = ranked.filter((s) => s.selected);
  const others = ranked.filter((s) => !s.selected);
  const topMovers = ranked.slice(0, picks.length);
  const overlap = topMovers.filter((s) => s.selected).length;

  // Factors are judged on stocks the scanner could pick (not excluded).
  const eligible = ranked.filter((s) => !s.excludedReason);
  const factors = FACTORS.map(([factor, read]) => {
    const pairs = eligible
      .map((s) => [read(s), s.trendAtr] as const)
      .filter(
        (p): p is readonly [number, number] =>
          p[0] !== undefined && Number.isFinite(p[0]),
      );
    return {
      factor,
      correlation: spearman(
        pairs.map((p) => p[0]),
        pairs.map((p) => p[1]),
      ),
      stocks: pairs.length,
    };
  });

  return {
    date: input.date,
    indexMovePct,
    universe: ranked.length,
    picks,
    topMovers,
    overlap,
    overlapByChance:
      ranked.length > 0 ? (picks.length * picks.length) / ranked.length : 0,
    medianTrendAtrPicks: median(picks.map((s) => s.trendAtr)),
    medianTrendAtrOthers: median(others.map((s) => s.trendAtr)),
    picksWithIndexPct:
      picks.length > 0
        ? (picks.filter((s) => s.withIndex).length / picks.length) * 100
        : 0,
    factors,
    missingData,
  };
}

const f = (x: number, digits = 2): string =>
  Number.isFinite(x) ? x.toFixed(digits) : 'n/a';

function whyNot(s: ScoredStock): string {
  if (s.selected) return 'PICKED';
  return s.excludedReason ?? s.skippedReason ?? 'not picked';
}

export function formatScorecard(card: DayScorecard): string {
  const line = (s: ScoredStock) =>
    `  ${String(s.moverRank).padStart(3)}  ${s.symbol.padEnd(16)} ${f(
      s.movePct,
    ).padStart(6)}%  ` +
    `${f(s.trendAtr).padStart(5)} ATR  ${(s.withIndex
      ? 'with'
      : 'against'
    ).padEnd(7)} ` +
    `scan rank ${s.rank ?? '-'}  ${whyNot(s)}`;
  const out = [
    `=== ${card.date}  Nifty ${f(card.indexMovePct)}%  (${
      card.universe
    } stocks scored) ===`,
    `Picks among the day's top ${card.picks.length} movers: ${card.overlap} ` +
      `(random picks would get ~${f(card.overlapByChance, 1)})`,
    `Median move of picks: ${f(card.medianTrendAtrPicks)} ATR, of the rest: ${f(
      card.medianTrendAtrOthers,
    )} ATR`,
    `Picks that moved with Nifty: ${f(card.picksWithIndexPct, 0)}%`,
    '',
    'Picks (mover rank, move, size in ATRs, direction vs Nifty):',
    ...card.picks.map(line),
    '',
    `Top ${card.topMovers.length} movers and why each was or was not picked:`,
    ...card.topMovers.map(line),
    '',
    'Does each scanner factor point to the big movers? (rank correlation with the move, -1..1)',
    ...card.factors.map(
      (x) =>
        `  ${x.factor.padEnd(10)} ${f(x.correlation).padStart(6)}   (${
          x.stocks
        } stocks)`,
    ),
  ];
  if (card.missingData.length > 0) {
    out.push(
      '',
      `Not scored (no candle for the day or short history): ${card.missingData.join(
        ', ',
      )}`,
    );
  }
  return out.join('\n');
}

/** Several days: totals of the headline numbers and the average factor correlation. */
export function formatSummary(cards: readonly DayScorecard[]): string {
  if (cards.length === 0) return 'No days scored.';
  const overlap = cards.reduce((a, c) => a + c.overlap, 0);
  const chance = cards.reduce((a, c) => a + c.overlapByChance, 0);
  const picks = cards.reduce((a, c) => a + c.picks.length, 0);
  const factorLines = FACTORS.map(([factor]) => {
    const values = cards
      .map(
        (c) =>
          c.factors.find((x) => x.factor === factor)?.correlation ?? Number.NaN,
      )
      .filter(Number.isFinite);
    const avg = values.length
      ? values.reduce((a, b) => a + b, 0) / values.length
      : Number.NaN;
    return `  ${factor.padEnd(10)} ${f(avg).padStart(6)}   (${
      values.length
    } days)`;
  });
  return [
    `=== Summary over ${cards.length} day(s) ===`,
    `Picks among top movers: ${overlap} of ${picks} (random would get ~${f(
      chance,
      1,
    )})`,
    'Average factor correlation with the move:',
    ...factorLines,
    'A factor near 0 or negative over many days is not helping the selection.',
  ].join('\n');
}
