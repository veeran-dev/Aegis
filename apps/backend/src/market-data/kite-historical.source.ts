import { Injectable } from '@nestjs/common';
import { formatIst } from '../clock/ist';
import type {
  HistoricalSource,
  HistoryBarSource,
  HistoryInterval,
  MinuteBar,
} from './backfill';
import { KiteAuthService } from './kite-auth/kite-auth.service';
import { MarketDataService } from './market-data.service';

/** Historical bars from the Kite historical API (candle repair and history load). */
@Injectable()
export class KiteHistoricalSource
  implements HistoricalSource, HistoryBarSource
{
  private readonly tokens = new Map<string, number>();

  constructor(
    private readonly auth: KiteAuthService,
    private readonly marketData: MarketDataService,
  ) {}

  minuteBars(symbol: string, from: Date, to: Date): Promise<MinuteBar[]> {
    return this.bars(symbol, 'minute', from, to);
  }

  async bars(
    symbol: string,
    interval: HistoryInterval,
    from: Date,
    to: Date,
  ): Promise<MinuteBar[]> {
    const token = await this.tokenFor(symbol);
    const client = this.auth.marketDataClient();
    const rows: unknown = await client.getHistoricalData(
      token,
      interval,
      kiteTime(from),
      // Kite's `to` is inclusive; step back so the next bucket is not fetched.
      kiteTime(new Date(to.getTime() - 1_000)),
    );
    if (!Array.isArray(rows)) {
      throw new Error('Kite returned invalid historical data');
    }
    return rows.map((row: unknown) => toMinuteBar(row));
  }

  private async tokenFor(symbol: string): Promise<number> {
    const cached = this.tokens.get(symbol);
    if (cached !== undefined) return cached;
    const { instrumentToken } = await this.marketData.lastPrice(symbol);
    this.tokens.set(symbol, instrumentToken);
    return instrumentToken;
  }
}

/** Kite expects IST wall-clock strings: "YYYY-MM-DD HH:MM:SS". */
function kiteTime(date: Date): string {
  return formatIst(date).slice(0, 19).replace('T', ' ');
}

function toMinuteBar(row: unknown): MinuteBar {
  if (typeof row !== 'object' || row === null) {
    throw new Error('Kite returned an invalid minute bar');
  }
  const { date, open, high, low, close, volume } = row as Record<
    string,
    unknown
  >;
  // The client may return the raw "+0530" offset, which Date cannot always parse.
  const start = new Date(
    typeof date === 'string'
      ? date.replace(/([+-]\d\d)(\d\d)$/, '$1:$2')
      : (date as Date),
  );
  const numbers = [open, high, low, close, volume];
  if (
    Number.isNaN(start.getTime()) ||
    numbers.some(
      (value) => typeof value !== 'number' || !Number.isFinite(value),
    )
  ) {
    throw new Error('Kite returned an invalid minute bar');
  }
  return {
    start,
    open: open as number,
    high: high as number,
    low: low as number,
    close: close as number,
    volume: volume as number,
  };
}
