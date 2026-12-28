import { picksConfig } from '../config/picks';
import { buildSeries, currentSymbol, type DayBars } from '../swing/history';
import type { SwingAction, SymbolRename } from '../swing/types';
import type { PriceBook, ShareHistory } from './types';

const ATR_SESSIONS = 14;

/** Wilder's average true range; sessions without a trade keep the last value. */
export function averageTrueRange(
  high: Float64Array,
  low: Float64Array,
  close: Float64Array,
  sessions = ATR_SESSIONS,
): Float64Array {
  const out = new Float64Array(close.length).fill(NaN);
  let previous = NaN;
  let sum = 0;
  let count = 0;
  let atr = NaN;
  for (let i = 0; i < close.length; i += 1) {
    if (Number.isFinite(close[i])) {
      if (Number.isFinite(previous)) {
        const range = Math.max(high[i], previous) - Math.min(low[i], previous);
        if (count < sessions) {
          sum += range;
          count += 1;
          if (count === sessions) atr = sum / sessions;
        } else atr = (atr * (sessions - 1) + range) / sessions;
      }
      previous = close[i];
    }
    out[i] = atr;
  }
  return out;
}

/** Split-adjusted daily candles of every share, on one list of sessions. */
export function buildPriceBook(
  days: readonly DayBars[],
  actions: readonly SwingAction[],
  renames: readonly SymbolRename[],
  etfs: ReadonlySet<string>,
  industry: ReadonlyMap<string, string>,
  cfg = picksConfig.model,
): PriceBook {
  const n = days.length;
  const asOf = days[n - 1]?.date ?? '';
  const recent = renames.filter((r) => r.date > (days[0]?.date ?? ''));
  const renamed = new Set(recent.map((r) => r.from));
  const closes = buildSeries(days, actions, renames);
  const shares = new Map<string, ShareHistory>();
  for (const [symbol, s] of closes) {
    if (etfs.has(symbol) && symbol !== cfg.marketSymbol) continue;
    const empty = () => new Float64Array(n).fill(NaN);
    shares.set(symbol, {
      symbol,
      open: empty(),
      high: empty(),
      low: empty(),
      close: empty(),
      turnover: s.turnover,
      atr: empty(),
      lastClose: s.lastClose,
    });
  }
  days.forEach(({ date, bars }, i) => {
    for (const bar of bars) {
      const symbol = renamed.has(bar.symbol)
        ? currentSymbol(bar.symbol, date, asOf, recent)
        : bar.symbol;
      const share = shares.get(symbol);
      if (!share || Number.isFinite(share.close[i]) || !(bar.close > 0)) {
        continue;
      }
      const factor = (closes.get(symbol)?.close[i] ?? NaN) / bar.close;
      share.open[i] = bar.open * factor;
      share.high[i] = bar.high * factor;
      share.low[i] = bar.low * factor;
      share.close[i] = bar.close * factor;
    }
  });
  for (const s of shares.values()) {
    s.atr = averageTrueRange(s.high, s.low, s.close);
  }
  const market = shares.get(cfg.marketSymbol);
  if (!market) throw new Error(`No ${cfg.marketSymbol} prices`);
  shares.delete(cfg.marketSymbol);
  return {
    dates: days.map((d) => d.date),
    shares: [...shares.values()],
    market,
    industry,
    regime: regimes(market.close, cfg.marketAverageSessions),
  };
}

function regimes(close: Float64Array, sessions: number): Int8Array {
  const out = new Int8Array(close.length).fill(-1);
  const recent: number[] = [];
  let sum = 0;
  for (let i = 0; i < close.length; i += 1) {
    if (Number.isFinite(close[i])) {
      recent.push(close[i]);
      sum += close[i];
      if (recent.length > sessions) sum -= recent.shift() as number;
    }
    const last = recent[recent.length - 1];
    out[i] = last > sum / recent.length ? 1 : -1;
  }
  return out;
}

/** The most traded shares on a session, judged only by what was known then. */
export function trainingPool(
  book: PriceBook,
  at: number,
  cfg = picksConfig.trainingPool,
): ShareHistory[] {
  const from = at - cfg.turnoverSessions + 1;
  if (from < 0) return [];
  const pool: { share: ShareHistory; value: number }[] = [];
  for (const share of book.shares) {
    // NaN history also fails here, so new listings wait their turn.
    if (!(share.close[at] >= cfg.minPrice)) continue;
    if (!Number.isFinite(share.close[at - cfg.minHistorySessions + 1])) {
      continue;
    }
    const sorted = share.turnover.slice(from, at + 1).sort();
    const value = sorted[sorted.length >> 1];
    if (value > 0) pool.push({ share, value });
  }
  return pool
    .sort(
      (a, b) =>
        b.value - a.value || a.share.symbol.localeCompare(b.share.symbol),
    )
    .slice(0, cfg.size)
    .map((p) => p.share);
}
