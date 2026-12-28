import { swingConfig, type SwingConfig } from '../config/swing';
import type { PriceSeries } from './history';
import type { MarketState, RankedShare, Ranking } from './types';

function median(values: Float64Array): number {
  const sorted = Float64Array.from(values).sort();
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Sample standard deviation of daily log returns over the last sessions. */
export function volatility(
  close: Float64Array,
  sessions: number,
  minimum: number,
): number {
  const returns: number[] = [];
  for (let i = Math.max(1, close.length - sessions); i < close.length; i += 1) {
    const r = Math.log(close[i] / close[i - 1]);
    if (Number.isFinite(r)) returns.push(r);
  }
  if (returns.length < minimum) return NaN;
  const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
  const sum = returns.reduce((a, r) => a + (r - mean) ** 2, 0);
  return Math.sqrt(sum / (returns.length - 1));
}

export function marketState(
  series: PriceSeries | undefined,
  cfg: SwingConfig['rule'] = swingConfig.rule,
): MarketState {
  const recent = series?.close.slice(-cfg.marketAverageSessions);
  if (
    !recent ||
    recent.length < cfg.marketAverageSessions ||
    !recent.every(Number.isFinite)
  ) {
    throw new Error(
      `Not enough ${cfg.marketSymbol} prices to judge the market`,
    );
  }
  const close = recent[recent.length - 1];
  const average = recent.reduce((a, b) => a + b, 0) / recent.length;
  return { close, average, strong: close > average };
}

/** The pool in order of strength, best first. Uses nothing after `date`. */
export function rankShares(
  date: string,
  series: ReadonlyMap<string, PriceSeries>,
  etfs: ReadonlySet<string>,
  cfg: SwingConfig['rule'] = swingConfig.rule,
): Ranking {
  const market = marketState(series.get(cfg.marketSymbol), cfg);
  const pool = [...series.values()]
    .filter(
      (s) =>
        !etfs.has(s.symbol) &&
        s.lastClose >= cfg.minPrice &&
        s.sessionsTraded >= cfg.minHistorySessions,
    )
    .map((s) => ({ s, value: median(s.turnover.slice(-cfg.turnoverSessions)) }))
    .filter(({ value }) => value > 0)
    .sort((a, b) => b.value - a.value || a.s.symbol.localeCompare(b.s.symbol))
    .slice(0, cfg.poolSize);

  const scored: Omit<RankedShare, 'rank'>[] = [];
  for (const { s } of pool) {
    const last = s.close.length - 1;
    const strength =
      s.close[last - cfg.skipSessions] /
        s.close[last - cfg.skipSessions - cfg.returnSessions] -
      1;
    const score =
      strength /
      volatility(s.close, cfg.volatilitySessions, cfg.minVolatilitySessions);
    if (Number.isFinite(score)) {
      scored.push({ symbol: s.symbol, score, strength, close: s.lastClose });
    }
  }
  scored.sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol));
  return {
    date,
    market,
    ranked: scored.map((share, i) => ({ ...share, rank: i + 1 })),
  };
}
