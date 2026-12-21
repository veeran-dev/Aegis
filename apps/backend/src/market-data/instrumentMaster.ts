import { Injectable } from '@nestjs/common';
import type { Clock } from '../clock/clock';
import { istDate } from '../clock/ist';
import type { AppLogger } from '../logger/appLogger';
import { nseTickSizeForPrice } from '../shared/tickSize';
import { KiteAuthService } from './kite-auth/kite-auth.service';

export interface InstrumentRow {
  symbol: string;
  instrumentToken: number;
  tickSize: number;
  lotSize: number;
}

export interface InstrumentSource {
  listInstruments(exchange: 'NSE'): Promise<InstrumentRow[]>;
}

@Injectable()
export class KiteInstrumentSource implements InstrumentSource {
  constructor(private readonly auth: KiteAuthService) {}

  async listInstruments(exchange: 'NSE'): Promise<InstrumentRow[]> {
    const rows = await this.auth.marketDataClient().getInstruments(exchange);
    if (!Array.isArray(rows)) throw new Error('Invalid instrument master');
    return rows
      .filter((row) => row.exchange === exchange && row.segment === exchange)
      .map((row) => ({
        symbol: `${exchange}:${row.tradingsymbol}`,
        instrumentToken: Number(row.instrument_token),
        tickSize: row.tick_size,
        lotSize: row.lot_size,
      }));
  }

  /** NSE stocks that have futures on NFO (index futures excluded). */
  async fnoUnderlyings(): Promise<string[]> {
    const rows = await this.auth.marketDataClient().getInstruments('NFO');
    if (!Array.isArray(rows)) throw new Error('Invalid NFO instrument master');
    const names = new Set<string>();
    for (const row of rows) {
      if (row.segment !== 'NFO-FUT' || row.instrument_type !== 'FUT') continue;
      const name = String(row.name ?? '').toUpperCase();
      if (!name || INDEX_UNDERLYINGS.has(name)) continue;
      if (!/^[A-Z0-9&._-]+$/.test(name)) continue;
      names.add(`NSE:${name}`);
    }
    return [...names].sort();
  }
}

/** Index futures on NFO; these are not stocks. */
const INDEX_UNDERLYINGS = new Set([
  'NIFTY',
  'BANKNIFTY',
  'FINNIFTY',
  'MIDCPNIFTY',
  'NIFTYNXT50',
  'SENSEX',
  'BANKEX',
]);

export class InstrumentMaster {
  private day?: string;
  private loading?: Promise<void>;
  private instruments = new Map<string, InstrumentRow>();

  constructor(
    private readonly clock: Clock,
    private readonly source: InstrumentSource | undefined,
    private readonly logger: AppLogger,
  ) {}

  load(): Promise<void> {
    const day = istDate(this.clock.now());
    if (this.day === day) return this.loading ?? Promise.resolve();
    this.day = day;
    this.instruments.clear();
    const loading = this.loadForDay(day);
    this.loading = loading;
    return loading;
  }

  tickSize(symbol: string): number | undefined {
    if (this.day !== istDate(this.clock.now())) return undefined;
    return this.instruments.get(symbol)?.tickSize;
  }

  private async loadForDay(day: string): Promise<void> {
    try {
      if (!this.source) throw new Error('instrument source not configured');
      const rows = await this.source.listInstruments('NSE');
      const instruments = new Map<string, InstrumentRow>();
      for (const row of rows) {
        if (
          !row.symbol.startsWith('NSE:') ||
          !Number.isSafeInteger(row.instrumentToken) ||
          row.instrumentToken <= 0 ||
          !Number.isSafeInteger(row.lotSize) ||
          row.lotSize <= 0 ||
          !Number.isFinite(row.tickSize) ||
          row.tickSize <= 0 ||
          Math.round(row.tickSize * 100) <= 0 ||
          !Number.isSafeInteger(Math.round(row.tickSize * 100)) ||
          Math.abs(row.tickSize * 100 - Math.round(row.tickSize * 100)) > 1e-8
        ) {
          this.logger.warn('Invalid instrument master row', {
            symbol: row.symbol,
          });
          continue;
        }
        if (instruments.has(row.symbol)) {
          throw new Error(`Duplicate instrument master symbol: ${row.symbol}`);
        }
        instruments.set(row.symbol, row);
      }
      if (this.day === day) this.instruments = instruments;
    } catch (error) {
      this.logger.warn(
        'Instrument master unavailable; using fallback tick sizes',
        {
          reason: error instanceof Error ? error.message : String(error),
        },
      );
    }
  }
}

/** Resolves one tick size for all signal and execution consumers. */
export class InstrumentTickSizes {
  private closes = new Map<string, number>();
  private fallbacks = new Map<string, number>();
  private day?: string;

  constructor(
    private readonly clock: Clock,
    private readonly master: InstrumentMaster,
    private readonly overrides: Readonly<Record<string, number>>,
    private readonly logger: AppLogger,
  ) {}

  setPreviousCloses(closes: ReadonlyMap<string, number>): void {
    this.closes = new Map(closes);
    this.fallbacks.clear();
    this.day = istDate(this.clock.now());
  }

  tickSize(symbol: string): number {
    const masterTick = this.master.tickSize(symbol);
    if (masterTick !== undefined) return masterTick;
    if (this.day !== istDate(this.clock.now())) {
      throw new Error(`Tick sizes not prepared for ${symbol} today`);
    }
    const cached = this.fallbacks.get(symbol);
    if (cached !== undefined) return cached;
    const close = this.closes.get(symbol);
    if (close !== undefined && Number.isFinite(close) && close > 0) {
      const tickSize = nseTickSizeForPrice(close);
      this.logger.warn('Using indicative previous-close tick size', {
        symbol,
        previousClose: close,
        tickSize,
      });
      this.fallbacks.set(symbol, tickSize);
      return tickSize;
    }
    const override = this.overrides[symbol];
    if (
      override !== undefined &&
      Number.isFinite(override) &&
      override >= 0.01 &&
      Math.abs(override * 100 - Math.round(override * 100)) < 1e-8
    ) {
      this.logger.warn('Using configured tick size override', {
        symbol,
        tickSize: override,
      });
      this.fallbacks.set(symbol, override);
      return override;
    }
    throw new Error(`Tick size unavailable for ${symbol}`);
  }
}
