import { formatIst } from '../clock/ist';
import type { CandleBar, CandleFile } from './candleDays';

const DAY_MS = 86_400_000;
/** Kite's limits for one history request, in days. */
const MAX_DAYS = { minute: 60, day: 2_000 } as const;
/** Daily candles needed before the first day: 120 trading days and holidays. */
const DAILY_LOOKBACK_DAYS = 200;
const OPEN = '09:15';
const LAST = '15:29';

/** The one read-only Kite call this needs. */
export interface HistoryClient {
  getHistoricalData(
    token: number,
    interval: 'minute' | 'day',
    from: string,
    to: string,
  ): Promise<unknown>;
}

export interface CandleDownload {
  client: HistoryClient;
  /** "NSE:SYMBOL" -> instrument token. */
  tokens: ReadonlyMap<string, number>;
  /** First and last day, YYYY-MM-DD. */
  from: string;
  to: string;
  wait: (ms: number) => Promise<void>;
  /** Pause between requests (Kite allows 3 a second). */
  pauseMs?: number;
  onSymbol?: (symbol: string) => void;
}

const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

function toBar(row: unknown): { date: string; time: string; bar: CandleBar } {
  const r = row as Record<string, unknown>;
  const start =
    r.date instanceof Date
      ? r.date
      : new Date(String(r.date).replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));
  const values = [r.open, r.high, r.low, r.close, r.volume];
  if (
    Number.isNaN(start.getTime()) ||
    !values.every((v) => typeof v === 'number' && Number.isFinite(v))
  ) {
    throw new Error('Kite returned an invalid candle');
  }
  const ist = formatIst(start);
  const time = ist.slice(11, 16);
  const [open, high, low, close, volume] = values as number[];
  return {
    date: ist.slice(0, 10),
    time,
    bar: [time, open, high, low, close, volume],
  };
}

/** Downloads 1-minute and daily candles in the simulator's file format. */
export async function downloadCandles(
  input: CandleDownload,
): Promise<CandleFile> {
  const { client, tokens, wait, pauseMs = 400 } = input;
  const fetch = async (
    token: number,
    interval: 'minute' | 'day',
    from: string,
  ) => {
    const rows: unknown[] = [];
    const end = Date.parse(input.to);
    for (let at = Date.parse(from); at <= end; ) {
      const last = Math.min(end, at + (MAX_DAYS[interval] - 1) * DAY_MS);
      await wait(pauseMs);
      const part = await client.getHistoricalData(
        token,
        interval,
        `${dayOf(at)} 00:00:00`,
        `${dayOf(last)} 23:59:59`,
      );
      if (!Array.isArray(part)) {
        throw new Error('Kite returned invalid candles');
      }
      rows.push(...part);
      at = last + DAY_MS;
    }
    return rows.map(toBar);
  };

  const file: CandleFile = {};
  for (const [symbol, token] of tokens) {
    const min: Record<string, CandleBar[]> = {};
    for (const { date, time, bar } of await fetch(
      token,
      'minute',
      input.from,
    )) {
      if (time >= OPEN && time <= LAST) (min[date] ??= []).push(bar);
    }
    const dailyFrom = dayOf(
      Date.parse(input.from) - DAILY_LOOKBACK_DAYS * DAY_MS,
    );
    const daily = (await fetch(token, 'day', dailyFrom)).map(
      ({ date, bar }): CandleBar => [
        date,
        bar[1],
        bar[2],
        bar[3],
        bar[4],
        bar[5],
      ],
    );
    file[symbol] = { min, daily };
    input.onSymbol?.(symbol);
  }
  return file;
}
