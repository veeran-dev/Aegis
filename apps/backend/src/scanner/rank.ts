import type { DailyCandle } from '../types/candle';
import type { FundamentalTier, ScanCandidate } from '../types/scanner';
import { riskConfig } from '../config/risk';
import {
  scannerConfig,
  watchCount,
  type ScannerConfig,
} from '../config/scanner';
import type { RulesConfig } from '../config/rules';
import type { MinimumMove } from '../shared/tradeCost';
import type { PreOpenQuote } from './ports';

export interface CandidateInput {
  symbol: string;
  /** Daily candles before today, oldest first. */
  daily: readonly DailyCandle[];
  preOpen?: PreOpenQuote;
  newsScore: number;
  sector?: string;
  group?: string;
  restricted: boolean;
  fundamentalTier: FundamentalTier;
  /** Price step, when the instrument list is available. */
  tickSize?: number;
  /** Price-changing corporate action with its ex-date today, if any. */
  corporateAction?: string;
  /** Smallest stop and target the risk limits allow, in percent of price. */
  minimumMove?: MinimumMove;
  /** The dailyMovers rule; only passed while it is switched on. */
  dailyMovers?: RulesConfig['dailyMovers'];
}

const mean = (xs: readonly number[]) =>
  xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : Number.NaN;

const finite = (x: number | undefined): x is number =>
  x !== undefined && Number.isFinite(x);

const CRORE = 1e7;

/**
 * Why a stock is not a daily mover; undefined when it is. Range and turnover
 * are judged day by day and must both hold on the same day. Pure.
 */
export function notADailyMover(
  daily: readonly DailyCandle[],
  rule: RulesConfig['dailyMovers'],
): string | undefined {
  const recent = daily.slice(-rule.days);
  const good = recent.filter(
    (d) =>
      d.close > 0 &&
      ((d.high - d.low) / d.close) * 100 >= rule.minRangePct &&
      d.close * d.volume >= rule.minTurnoverCrore * CRORE,
  ).length;
  return good >= rule.minDays
    ? undefined
    : `moved ${rule.minRangePct}% with ₹${rule.minTurnoverCrore} crore traded on only ${good} of the last ${recent.length} days, needs ${rule.minDays}`;
}

/** Measures one stock and applies the hard filters. Pure. */
export function buildCandidate(
  input: CandidateInput,
  config: ScannerConfig = scannerConfig,
): ScanCandidate {
  const { daily } = input;
  const last = daily[daily.length - 1];
  const volumeWindow = daily.slice(-config.volumeLookbackDays);
  const rangeWindow = daily.slice(-config.rangeLookbackDays);
  const avgVolume = mean(volumeWindow.map((d) => d.volume));
  const relVolume = last && avgVolume > 0 ? last.volume / avgVolume : undefined;
  const avgRangePct = mean(
    rangeWindow
      .filter((d) => d.close > 0)
      .map((d) => ((d.high - d.low) / d.close) * 100),
  );
  const prevClose = last?.close ?? input.preOpen?.prevClose;
  const gapPct =
    input.preOpen && finite(prevClose) && prevClose > 0
      ? ((input.preOpen.lastPrice - prevClose) / prevClose) * 100
      : undefined;
  const buy = input.preOpen?.buyQty ?? 0;
  const sell = input.preOpen?.sellQty ?? 0;
  const imbalance = buy + sell > 0 ? (buy - sell) / (buy + sell) : undefined;

  const candidate: ScanCandidate = {
    symbol: input.symbol,
    ...(input.sector ? { sector: input.sector } : {}),
    ...(input.group ? { group: input.group } : {}),
    ...(finite(prevClose) ? { prevClose } : {}),
    ...(finite(relVolume) ? { relVolume } : {}),
    ...(finite(avgRangePct) ? { avgRangePct } : {}),
    ...(finite(gapPct) ? { gapPct } : {}),
    ...(finite(imbalance) ? { imbalance } : {}),
    newsScore: input.newsScore,
    fundamentalTier: input.fundamentalTier,
    score: 0,
    selected: false,
  };

  const { filters } = config;
  const exchangeClose = input.preOpen?.prevClose;
  const mismatchPct =
    last && finite(exchangeClose) && exchangeClose > 0
      ? Math.abs(last.close / exchangeClose - 1) * 100
      : undefined;
  // The spread is never smaller than one price step.
  const tickPct =
    finite(input.tickSize) && finite(prevClose)
      ? (input.tickSize / prevClose) * 100
      : undefined;
  const maxSpreadPct = riskConfig.maxSpreadPct * 100;
  const quiet = input.dailyMovers
    ? notADailyMover(daily, input.dailyMovers)
    : undefined;
  const reason =
    daily.length < config.minHistoryDays
      ? `only ${daily.length} daily candles`
      : input.restricted
      ? 'in ASM/GSM list'
      : input.fundamentalTier === 'EXCLUDE'
      ? 'fundamentals EXCLUDE'
      : !finite(prevClose) || prevClose < filters.minPrice
      ? `price below ${filters.minPrice}`
      : !finite(avgRangePct) || avgRangePct < filters.minAvgRangePct
      ? `average range ${
          finite(avgRangePct) ? avgRangePct.toFixed(2) : 'n/a'
        }% below ${filters.minAvgRangePct}%`
      : input.corporateAction
      ? `ex-date today: ${input.corporateAction}`
      : finite(mismatchPct) && mismatchPct > filters.maxPrevCloseMismatchPct
      ? `stored close ${prevClose} differs from the exchange's by ${mismatchPct.toFixed(
          1,
        )}%: history not adjusted`
      : finite(tickPct) && tickPct > maxSpreadPct
      ? `price step ${tickPct.toFixed(
          3,
        )}% above the ${maxSpreadPct}% spread limit`
      : input.minimumMove &&
        avgRangePct < filters.minRangeToTarget * input.minimumMove.targetPct
      ? `average range ${avgRangePct.toFixed(2)}% below ${
          filters.minRangeToTarget
        }x the smallest target (${input.minimumMove.targetPct.toFixed(2)}%)`
      : quiet
      ? quiet
      : finite(gapPct) && Math.abs(gapPct) > filters.maxAbsGapPct
      ? `gap ${gapPct.toFixed(2)}% beyond ${filters.maxAbsGapPct}%`
      : undefined;
  return reason ? { ...candidate, excludedReason: reason } : candidate;
}

/**
 * The `count` most-traded stocks by average daily turnover (close x volume)
 * over the last `days` candles, in the order given. Stocks without usable
 * candles come last; ties break by symbol. Pure.
 */
export function mostTraded(
  stocks: ReadonlyArray<{ symbol: string; daily: readonly DailyCandle[] }>,
  count: number,
  days: number,
): string[] {
  const turnover = stocks.map(({ symbol, daily }) => {
    const average = mean(daily.slice(-days).map((d) => d.close * d.volume));
    return { symbol, average: Number.isFinite(average) ? average : 0 };
  });
  const kept = new Set(
    turnover
      .sort((a, b) => b.average - a.average || a.symbol.localeCompare(b.symbol))
      .slice(0, count)
      .map((t) => t.symbol),
  );
  return stocks.map((s) => s.symbol).filter((symbol) => kept.has(symbol));
}

/** Min-max scaling to 0..1 across the eligible stocks (0.5 when all equal). */
function scaler(values: readonly number[]): (x: number | undefined) => number {
  const finiteValues = values.filter(Number.isFinite);
  const lo = Math.min(...finiteValues);
  const hi = Math.max(...finiteValues);
  return (x) => {
    if (!finite(x) || finiteValues.length === 0) return 0;
    if (hi === lo) return 0.5;
    return (x - lo) / (hi - lo);
  };
}

/**
 * Scores eligible stocks, ranks them, and selects the top N subject to the
 * per-sector and per-group caps. Ties break by symbol so replays are deterministic. Pure.
 */
export function selectWatchlist(
  candidates: readonly ScanCandidate[],
  config: ScannerConfig = scannerConfig,
): { selected: string[]; candidates: ScanCandidate[] } {
  const eligible = candidates.filter((c) => !c.excludedReason);
  const relVol = scaler(eligible.map((c) => c.relVolume ?? Number.NaN));
  const gap = scaler(
    eligible.map((c) => (finite(c.gapPct) ? Math.abs(c.gapPct) : Number.NaN)),
  );
  const range = scaler(eligible.map((c) => c.avgRangePct ?? Number.NaN));
  const w = config.weights;

  const scored = eligible.map((c) => {
    const raw =
      w.relVolume * relVol(c.relVolume) +
      w.gap * gap(finite(c.gapPct) ? Math.abs(c.gapPct) : undefined) +
      w.range * range(c.avgRangePct) +
      w.news * Math.min(1, Math.abs(c.newsScore));
    const factor =
      c.fundamentalTier === 'CAUTION' ? config.cautionScoreFactor : 1;
    return { ...c, score: Number((raw * factor).toFixed(6)) };
  });
  scored.sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol));

  const topN = watchCount(config);
  const perSector = new Map<string, number>();
  const perGroup = new Map<string, number>();
  const selected: string[] = [];
  const ranked = scored.map((c, index) => {
    const rank = index + 1;
    if (selected.length >= topN) {
      return { ...c, rank, skippedReason: `outside top ${topN}` };
    }
    const sectorKey = c.sector ?? `__${c.symbol}`;
    const used = perSector.get(sectorKey) ?? 0;
    if (c.sector && used >= config.maxPerSector) {
      return {
        ...c,
        rank,
        skippedReason: `sector ${c.sector} already has ${config.maxPerSector}`,
      };
    }
    const groupUsed = c.group ? perGroup.get(c.group) ?? 0 : 0;
    if (c.group && groupUsed >= config.maxPerGroup) {
      return {
        ...c,
        rank,
        skippedReason: `group ${c.group} already has ${config.maxPerGroup}`,
      };
    }
    perSector.set(sectorKey, used + 1);
    if (c.group) perGroup.set(c.group, groupUsed + 1);
    selected.push(c.symbol);
    return { ...c, rank, selected: true };
  });

  const excluded = candidates
    .filter((c) => c.excludedReason)
    .map((c) => ({ ...c, score: 0, selected: false }));
  return { selected, candidates: [...ranked, ...excluded] };
}
