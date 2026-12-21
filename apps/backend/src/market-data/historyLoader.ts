import type { Clock } from '../clock/clock';
import { istDate, istDayStart } from '../clock/ist';
import { marketConfig, type MarketConfig } from '../config/market';
import type { AppLogger } from '../logger/appLogger';
import type { Candle, DailyCandle } from '../types/candle';
import type { AlertLevel, IntradayTimeframe } from '../types/core';
import type { HistoryBarSource, HistoryInterval, MinuteBar } from './backfill';
import type { CandleRepository, DailyCandleStore } from './candleRepository';
import { RateLimiter } from './rateLimiter';

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
/** Calendar days scanned for the previous trading days (covers long weekends). */
const INTRADAY_LOOKBACK_DAYS = 10;
/** Calendar days of daily candles requested to obtain 60 trading days. */
const DAILY_LOOKBACK_DAYS = 120;

const INTRADAY: ReadonlyArray<{
  timeframe: IntradayTimeframe;
  interval: HistoryInterval;
  minutes: number;
}> = [
  { timeframe: '5m', interval: '5minute', minutes: 5 },
  { timeframe: '15m', interval: '15minute', minutes: 15 },
];

export interface HistoryLoaderDeps {
  clock: Clock;
  source: HistoryBarSource;
  candles: CandleRepository;
  daily: DailyCandleStore;
  logger: AppLogger;
  alert: (level: AlertLevel, message: string) => void;
  config?: MarketConfig;
  sleep?: (ms: number) => Promise<void>;
}

export interface HistoryLoadResult {
  symbol: string;
  ok: boolean;
}

/**
 * Makes sure the candle store holds what the pre-market modules need: recent
 * daily candles (Levels) and the previous trading days of 5m/15m candles
 * (Levels ATR5, Indicator seeding). Market data owns candle storage, so this
 * loader lives here and the other modules only read. Safe to run repeatedly.
 */
export class HistoryLoader {
  private readonly config: MarketConfig;
  private readonly limiter: RateLimiter;

  constructor(private readonly deps: HistoryLoaderDeps) {
    this.config = deps.config ?? marketConfig;
    this.limiter = new RateLimiter(
      deps.clock,
      this.config.backfill.maxRequestsPerSecond,
      deps.sleep,
    );
  }

  /** Loads history for each symbol; a failing symbol alerts and the rest continue. */
  async ensure(symbols: readonly string[]): Promise<HistoryLoadResult[]> {
    const results: HistoryLoadResult[] = [];
    for (const symbol of symbols) {
      try {
        await this.loadDaily(symbol);
        for (const spec of INTRADAY) await this.loadIntraday(symbol, spec);
        results.push({ symbol, ok: true });
      } catch (error) {
        const reason = describeHistoryError(error);
        this.deps.logger.error('History load failed', {
          symbol,
          reason,
          correlationId: `history:${symbol}`,
        });
        this.deps.alert(
          'error',
          `History load failed for ${symbol}: ${reason}`,
        );
        results.push({ symbol, ok: false });
      }
    }
    return results;
  }

  /**
   * Makes sure each symbol has daily candles up to `latestTradeDate` (the
   * previous trading day). Symbols already up to date cost no Kite call, so
   * after the first day a 100-200 stock universe refreshes quickly.
   * Returns the symbols whose daily history is usable.
   */
  async ensureDaily(
    symbols: readonly string[],
    latestTradeDate: string | undefined,
  ): Promise<string[]> {
    const today = istDate(this.deps.clock.now());
    const ready: string[] = [];
    let fetched = 0;
    let failed = 0;
    for (const symbol of symbols) {
      try {
        const stored = await this.deps.daily.readDaily(symbol, today, 1);
        const last = stored[stored.length - 1]?.tradeDate;
        if (!latestTradeDate || last !== latestTradeDate) {
          await this.loadDaily(symbol);
          fetched += 1;
        }
        ready.push(symbol);
      } catch (error) {
        failed += 1;
        this.deps.logger.warn('Universe daily history unavailable', {
          symbol,
          reason: describeHistoryError(error),
        });
      }
    }
    this.deps.logger.info('Universe daily history ready', {
      symbols: symbols.length,
      fetched,
      failed,
    });
    return ready;
  }

  private async loadDaily(symbol: string): Promise<void> {
    const now = this.deps.clock.now();
    const today = istDate(now);
    const dayStart = istDayStart(now);
    await this.limiter.acquire();
    const bars = await this.deps.source.bars(
      symbol,
      'day',
      new Date(dayStart.getTime() - DAILY_LOOKBACK_DAYS * DAY_MS),
      dayStart,
    );
    const daily: DailyCandle[] = bars
      .map((bar) => ({
        symbol,
        tradeDate: istDate(bar.start),
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        volume: bar.volume,
      }))
      .filter((candle) => candle.tradeDate < today);
    if (daily.length === 0) throw new Error('no daily candles returned');
    await this.deps.daily.upsertDaily(daily);
  }

  private async loadIntraday(
    symbol: string,
    spec: (typeof INTRADAY)[number],
  ): Promise<void> {
    const now = this.deps.clock.now();
    const today = istDate(now);
    const dayStart = istDayStart(now);
    await this.limiter.acquire();
    const bars = await this.deps.source.bars(
      symbol,
      spec.interval,
      new Date(dayStart.getTime() - INTRADAY_LOOKBACK_DAYS * DAY_MS),
      dayStart,
    );
    const previousDays = [
      ...new Set(
        bars.map((bar) => istDate(bar.start)).filter((d) => d < today),
      ),
    ]
      .sort()
      .slice(-this.config.indicators.seedDays);
    const wanted = new Set(previousDays);
    const candles = bars
      .filter((bar) => wanted.has(istDate(bar.start)))
      .map((bar) => toCandle(symbol, spec, bar));
    if (candles.length === 0) {
      throw new Error(`no ${spec.timeframe} candles returned`);
    }
    await this.deps.candles.upsert(candles);
  }
}

function describeHistoryError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (
    typeof error === 'object' &&
    error !== null &&
    'message' in error &&
    typeof error.message === 'string'
  ) {
    return 'error_type' in error && typeof error.error_type === 'string'
      ? `${error.error_type}: ${error.message}`
      : error.message;
  }
  return String(error);
}

function toCandle(
  symbol: string,
  spec: (typeof INTRADAY)[number],
  bar: MinuteBar,
): Candle {
  return {
    symbol,
    timeframe: spec.timeframe,
    start: bar.start,
    end: new Date(bar.start.getTime() + spec.minutes * MINUTE_MS),
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    volume: bar.volume,
    // Tick prices are not available for history; typical price approximates VWAP.
    vwapNumerator: ((bar.high + bar.low + bar.close) / 3) * bar.volume,
    tickCount: 0,
    dirty: false,
    source: 'backfill',
  };
}
