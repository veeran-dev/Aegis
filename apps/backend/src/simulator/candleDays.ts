import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { z } from 'zod';
import { instrumentConfig } from '../config/instruments';
import { marketConfig } from '../config/market';
import { simulatorConfig, type SimulatorConfig } from '../config/simulator';
import type { KiteTickEvent } from '../market-data/kiteTickerAdapter';
import { nseTickSizeForPrice } from '../shared/tickSize';
import type { Candle, DailyCandle } from '../types/candle';
import type { SimDayData } from './dayData';
import type { DaySource } from './daySource';
import type { SimDayOption } from './dbDayLoader';

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const SESSION_OPEN = 9 * 60 + 15;
const LAST_MINUTE = 15 * 60 + 29;
/** Continuous trading may stop here on closing-auction days. */
const AUCTION_FROM = 15 * 60 + 15;
/** A shorter session (Muhurat trading) is neither simulated nor used as history. */
const MIN_SESSION_MINUTES = 300;
/** Same as the recorded days: earlier candles for indicators and usual volume. */
const LOOKBACK_DAYS = 21;
const MIN_EARLIER_SESSIONS = 10;
const DAILY_LIMIT = 120;
/** The order book is not in candles: deep enough that size never matters. */
const BOOK_QUANTITY = 1_000_000;
/** Seconds within the minute at which a candle's four prices are played. */
const PRICE_SECONDS = [5, 20, 35, 50];
/** Those ticks are 15 seconds apart, so the clock can take bigger steps. */
const STEP_MS = 5_000;
export const candleDayConfig: SimulatorConfig = {
  ...simulatorConfig,
  maxStepMs: STEP_MS,
};

const number = z.number().finite();
/** [HH:MM or YYYY-MM-DD, open, high, low, close, volume] */
const barSchema = z.tuple([z.string(), number, number, number, number, number]);
const fileSchema = z.record(
  z.string(),
  z.object({
    /** 1-minute candles by date. */
    min: z.record(z.string(), z.array(barSchema)),
    daily: z.array(barSchema),
  }),
);

export type CandleBar = z.infer<typeof barSchema>;
/** One downloaded file: symbol -> its 1-minute and daily candles. */
export type CandleFile = z.infer<typeof fileSchema>;

const minuteOf = (hhmm: string): number =>
  Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

const at = (date: string, minute: number, second = 0): Date =>
  new Date(
    Date.parse(`${date}T00:00:00.000+05:30`) +
      minute * MINUTE_MS +
      second * 1_000,
  );

/** Joins several files; a later file wins where both have the same day. */
export function mergeCandleFiles(files: readonly CandleFile[]): CandleFile {
  const merged: CandleFile = {};
  for (const file of files) {
    for (const [symbol, data] of Object.entries(file)) {
      const known = merged[symbol];
      const daily = new Map(
        [...(known?.daily ?? []), ...data.daily].map((bar) => [bar[0], bar]),
      );
      merged[symbol] = {
        min: { ...known?.min, ...data.min },
        daily: [...daily.values()].sort((a, b) => a[0].localeCompare(b[0])),
      };
    }
  }
  return merged;
}

/** Reads every *.json and *.json.gz of a folder, in name order. */
export function readCandleFolder(directory: string): CandleFile {
  if (!existsSync(directory)) return {};
  return mergeCandleFiles(
    readdirSync(directory)
      .filter((name) => /\.json(\.gz)?$/.test(name))
      .sort()
      .map((name) => {
        const raw = readFileSync(join(directory, name));
        const text = name.endsWith('.gz') ? gunzipSync(raw) : raw;
        const parsed = fileSchema.safeParse(JSON.parse(text.toString('utf8')));
        if (!parsed.success) {
          throw new Error(`${name} is not a simulator candle file`);
        }
        return parsed.data;
      }),
  );
}

/** Builds 5m or 15m candles from the 1-minute candles of one day. */
function aggregate(
  symbol: string,
  date: string,
  bars: readonly CandleBar[],
  minutes: 5 | 15,
): Candle[] {
  const buckets = new Map<number, CandleBar[]>();
  for (const bar of bars) {
    const bucket = Math.floor((minuteOf(bar[0]) - SESSION_OPEN) / minutes);
    buckets.set(bucket, [...(buckets.get(bucket) ?? []), bar]);
  }
  return [...buckets]
    .sort(([a], [b]) => a - b)
    .map(([bucket, group]) => {
      const start = at(date, SESSION_OPEN + bucket * minutes);
      return {
        symbol,
        timeframe: `${minutes}m` as const,
        start,
        end: new Date(start.getTime() + minutes * MINUTE_MS),
        open: group[0][1],
        high: Math.max(...group.map((b) => b[2])),
        low: Math.min(...group.map((b) => b[3])),
        close: group[group.length - 1][4],
        volume: group.reduce((sum, b) => sum + b[5], 0),
        vwapNumerator: group.reduce(
          (sum, b) => sum + ((b[1] + b[2] + b[3] + b[4]) / 4) * b[5],
          0,
        ),
        tickCount: group.length * PRICE_SECONDS.length,
        dirty: false,
        source: 'backfill' as const,
      };
    });
}

/**
 * Plays each 1-minute candle as four ticks. The order of high and low inside
 * the minute is not known: it goes against the candle first (a rising minute
 * touches its low before its high). Spread is one price step.
 */
function ticksOf(
  symbol: string,
  token: number,
  date: string,
  bars: readonly CandleBar[],
): KiteTickEvent[] {
  const isIndex = symbol === instrumentConfig.indexSymbol;
  const open = bars[0][1];
  const step = isIndex ? 0 : nseTickSizeForPrice(open);
  let volume = 0;
  const tick = (time: Date, price: number): KiteTickEvent => ({
    type: 'tick',
    instrument: symbol,
    instrumentToken: token,
    lastPrice: price,
    receivedAt: time.toISOString(),
    exchangeTimestamp: time.toISOString(),
    lastTradeTimestamp: null,
    tradable: !isIndex,
    mode: 'full',
    openInterest: null,
    quote: {
      // The day's high and low are not known yet at this point of the day.
      ohlc: { open, high: 0, low: 0, close: 0 },
      changePercent: 0,
      lastTradedQuantity: 1,
      averageTradedPrice: 0,
      volumeTraded: Math.round(volume),
      totalBuyQuantity: BOOK_QUANTITY,
      totalSellQuantity: BOOK_QUANTITY,
    },
    depth: isIndex
      ? null
      : {
          buy: [{ quantity: BOOK_QUANTITY, price, orders: 1 }],
          sell: [
            {
              quantity: BOOK_QUANTITY,
              price: Math.round((price + step) * 100) / 100,
              orders: 1,
            },
          ],
        },
  });

  const played = [...bars];
  const last = bars[bars.length - 1];
  // Closing-auction days have no trades after 15:15: hold the last price, so
  // the square-off still sees a quote.
  if (minuteOf(last[0]) < AUCTION_FROM) {
    for (let m = AUCTION_FROM; m <= LAST_MINUTE; m += 1) {
      const time = `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
      played.push([time, last[4], last[4], last[4], last[4], 0]);
    }
  }
  const ticks = [tick(at(date, SESSION_OPEN - 1, 30), open)];
  for (const [time, o, h, l, c, v] of played) {
    (c >= o ? [o, l, h, c] : [o, h, l, c]).forEach((price, i) => {
      volume += v / PRICE_SECONDS.length;
      ticks.push(tick(at(date, minuteOf(time), PRICE_SECONDS[i]), price));
    });
  }
  return ticks;
}

/**
 * Days from downloaded 1-minute candles, for dates without recorded ticks.
 * Less exact than recorded ticks: price moves inside a minute, the spread and
 * the order book are assumed.
 */
export class CandleDays implements DaySource {
  readonly config = candleDayConfig;
  private readonly index: CandleFile[string] | undefined;
  /** Full sessions, oldest first. */
  private readonly sessions: string[];

  constructor(private readonly candles: CandleFile) {
    this.index = candles[instrumentConfig.indexSymbol];
    this.sessions = Object.entries(this.index?.min ?? {})
      .filter(([, bars]) => bars.length >= MIN_SESSION_MINUTES)
      .map(([date]) => date)
      .sort();
  }

  async list(): Promise<SimDayOption[]> {
    return this.sessions
      .filter(
        (date) => this.earlierSessions(date).length >= MIN_EARLIER_SESSIONS,
      )
      .map((date) => ({
        date,
        instruments: Object.keys(this.candles)
          .filter((symbol) => this.usable(symbol, date))
          .sort()
          .map((symbol) => ({
            symbol,
            ticks: this.candles[symbol].min[date].length * PRICE_SECONDS.length,
          })),
      }))
      .filter((day) => day.instruments.length > 1)
      .reverse();
  }

  async load(date: string, stocks: readonly string[]): Promise<SimDayData> {
    const instruments = [
      ...new Set([...stocks, instrumentConfig.indexSymbol]),
    ].sort();
    const missing = instruments.filter((s) => !this.usable(s, date));
    if (missing.length > 0) {
      throw new Error(`No candles on ${date} for ${missing.join(', ')}`);
    }
    const ticks = instruments
      .flatMap((symbol, i) =>
        ticksOf(symbol, i + 1, date, this.candles[symbol].min[date]),
      )
      .map((event) => ({ event, time: Date.parse(event.receivedAt) }))
      .sort(
        (a, b) =>
          a.time - b.time || a.event.instrumentToken - b.event.instrumentToken,
      )
      .map(({ event }) => event);
    const daily = instruments.flatMap((symbol) =>
      this.dailyBefore(symbol, date)
        .slice(-DAILY_LIMIT)
        .map(
          ([tradeDate, open, high, low, close, volume]): DailyCandle => ({
            symbol,
            tradeDate,
            open,
            high,
            low,
            close,
            volume,
          }),
        ),
    );
    const earlier = this.earlierSessions(date);
    const intraday = instruments.flatMap((symbol) =>
      earlier.flatMap((d) => {
        const bars = this.candles[symbol].min[d] ?? [];
        return [
          ...aggregate(symbol, d, bars, 5),
          ...aggregate(symbol, d, bars, 15),
        ];
      }),
    );
    return { date, instruments, ticks, daily, intraday };
  }

  private usable(symbol: string, date: string): boolean {
    const bars = this.candles[symbol]?.min[date];
    return (
      bars !== undefined &&
      bars.length >= MIN_SESSION_MINUTES &&
      this.dailyBefore(symbol, date).length >=
        marketConfig.levels.minDailyCandles
    );
  }

  private dailyBefore(symbol: string, date: string): CandleBar[] {
    return this.candles[symbol].daily.filter((bar) => bar[0] < date);
  }

  private earlierSessions(date: string): string[] {
    const from = Date.parse(date) - LOOKBACK_DAYS * DAY_MS;
    return this.sessions.filter((d) => d < date && Date.parse(d) >= from);
  }
}
