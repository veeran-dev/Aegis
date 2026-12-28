import { swingConfig } from '../config/swing';
import { fetchSurveillance } from '../reference-data/surveillance';
import { describeError } from '../shared/describeError';
import { NSE_RSS_HEADERS } from '../shared/rss';
import { parseDailyArchive, parseRenames } from './dailyFile';
import type { SwingSource } from './ports';
import type { DailyFile, SymbolRename } from './types';

const HOST = 'https://nsearchives.nseindia.com';
const DAILY = `${HOST}/archives/equities/bhavcopy/pr/PR%s.zip`;
const RENAMES = `${HOST}/content/equities/symbolchange.csv`;

export const pause = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** NSE's public archive. No Kite login, so it cannot disturb the live feed. */
export class NseSwingSource implements SwingSource {
  constructor(
    private readonly get: typeof fetch = fetch,
    private readonly cfg = swingConfig.download,
  ) {}

  async daily(date: string): Promise<DailyFile | undefined> {
    const [year, month, day] = date.split('-');
    const url = DAILY.replace('%s', `${day}${month}${year.slice(2)}`);
    const body = await this.download(url, `NSE file of ${date}`);
    return body && parseDailyArchive(body, date);
  }

  async renames(): Promise<SymbolRename[]> {
    const body = await this.download(RENAMES, 'NSE symbol changes');
    const renames = parseRenames(body?.toString('latin1') ?? '');
    if (renames.length === 0) throw new Error('NSE symbol changes: empty file');
    return renames;
  }

  async surveillance(date: string): Promise<Set<string>> {
    const { symbols } = await fetchSurveillance(date, this.get);
    return new Set(symbols.map((s) => s.replace(/^NSE:/, '')));
  }

  /** Undefined on HTTP 404. */
  private async download(
    url: string,
    label: string,
  ): Promise<Buffer | undefined> {
    let failure = '';
    for (let attempt = 0; attempt <= this.cfg.retries; attempt += 1) {
      if (attempt > 0) await pause(this.cfg.retryDelayMs);
      try {
        const response = await this.get(url, {
          headers: { ...NSE_RSS_HEADERS, accept: '*/*' },
          signal: AbortSignal.timeout(this.cfg.timeoutMs),
        });
        if (response.ok) return Buffer.from(await response.arrayBuffer());
        await response.body?.cancel();
        if (response.status === 404) return undefined;
        failure = `HTTP ${response.status}`;
      } catch (error) {
        failure = describeError(error);
      }
    }
    throw new Error(`${label}: ${failure}`);
  }
}
