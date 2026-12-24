import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { formatIst } from '../clock/ist';
import type { Bar, Days } from './stocksInPlay';

const DAY_MS = 86_400_000;
/** Kite's limit for one 15-minute history request. */
const MAX_DAYS_PER_REQUEST = 200;
const SESSION = { from: '09:15', to: '15:15' };

/** The one read-only Kite call this needs. */
export interface CandleClient {
  getHistoricalData(
    token: number,
    interval: '15minute',
    from: string,
    to: string,
  ): Promise<unknown>;
}

export class LoginExpiredError extends Error {}

export interface CandleCacheDeps {
  /** Folder for the downloaded candles; a second run reads them from here. */
  directory: string;
  /** Undefined: only read what is already downloaded. */
  client: CandleClient | undefined;
  wait: (ms: number) => Promise<void>;
  /** Pause between requests (Kite allows 3 a second). */
  pauseMs?: number;
  retries?: number;
}

/** Inclusive date ranges of at most 200 days that cover `from` to `to`. */
export function dateChunks(from: string, to: string): Array<[string, string]> {
  const chunks: Array<[string, string]> = [];
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const end = Date.parse(to);
  for (let at = Date.parse(from); at <= end; ) {
    const last = Math.min(end, at + (MAX_DAYS_PER_REQUEST - 1) * DAY_MS);
    chunks.push([day(at), day(last)]);
    at = last + DAY_MS;
  }
  return chunks;
}

/** Downloads 15-minute candles once and keeps them on disk. */
export class CandleCache {
  constructor(private readonly deps: CandleCacheDeps) {}

  /** Candles of the regular session by IST date; undefined when not available. */
  async days(
    symbol: string,
    token: number | undefined,
    from: string,
    to: string,
  ): Promise<Days | undefined> {
    const days: Record<string, readonly Bar[]> = {};
    for (const [start, end] of dateChunks(from, to)) {
      const path = join(
        this.deps.directory,
        encodeURIComponent(symbol),
        `${start}_${end}.json`,
      );
      let chunk = await readJson(path);
      if (!chunk) {
        if (!this.deps.client || token === undefined) return undefined;
        chunk = groupByDay(
          await this.request(this.deps.client, token, start, end),
        );
        await writeJson(path, chunk);
      }
      Object.assign(days, chunk);
    }
    return days;
  }

  private async request(
    client: CandleClient,
    token: number,
    from: string,
    to: string,
  ): Promise<unknown> {
    const { wait, pauseMs = 400, retries = 5 } = this.deps;
    for (let attempt = 1; ; attempt += 1) {
      await wait(attempt === 1 ? pauseMs : 2_000 * attempt);
      try {
        return await client.getHistoricalData(
          token,
          '15minute',
          `${from} 00:00:00`,
          `${to} 23:59:59`,
        );
      } catch (error) {
        const type = (error as { error_type?: unknown } | null)?.error_type;
        if (type === 'TokenException') {
          throw new LoginExpiredError('The Kite login is no longer valid.');
        }
        if (type === 'InputException' || attempt > retries) throw error;
      }
    }
  }
}

export function groupByDay(rows: unknown): Record<string, Bar[]> {
  if (!Array.isArray(rows)) throw new Error('Kite returned invalid candles');
  const days: Record<string, Bar[]> = {};
  for (const row of rows as Array<Record<string, unknown>>) {
    const start =
      row.date instanceof Date
        ? row.date
        : new Date(String(row.date).replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));
    const values = [row.open, row.high, row.low, row.close, row.volume];
    if (
      Number.isNaN(start.getTime()) ||
      !values.every((v) => typeof v === 'number' && Number.isFinite(v))
    ) {
      throw new Error('Kite returned an invalid candle');
    }
    const ist = formatIst(start);
    const time = ist.slice(11, 16);
    if (time < SESSION.from || time > SESSION.to) continue;
    const [open, high, low, close, volume] = values as number[];
    (days[ist.slice(0, 10)] ??= []).push([
      time,
      open,
      high,
      low,
      close,
      volume,
    ]);
  }
  return days;
}

async function readJson(
  path: string,
): Promise<Record<string, Bar[]> | undefined> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as Record<string, Bar[]>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** Written aside first, so a stopped download never leaves half a file. */
async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(`${path}.part`, JSON.stringify(value));
  await rename(`${path}.part`, path);
}
