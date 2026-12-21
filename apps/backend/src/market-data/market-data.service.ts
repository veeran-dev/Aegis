import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { KiteAuthService } from './kite-auth/kite-auth.service';

export type ReferenceTimeframe = '5m' | '15m';

export interface ReferenceCandle {
  start: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

const KITE_INTERVALS = { '5m': '5minute', '15m': '15minute' } as const;
const IST_OFFSET_MS = 5.5 * 3_600_000;

export interface MarketQuote {
  instrument: string;
  instrumentToken: number;
  lastPrice: number;
  fetchedAt: string;
}

@Injectable()
export class MarketDataService {
  private readonly logger = new Logger(MarketDataService.name);

  constructor(private readonly auth: KiteAuthService) {}

  async lastPrice(instrument: unknown): Promise<MarketQuote> {
    const quotes = await this.lastPrices([instrument]);
    return quotes[0];
  }

  async lastPrices(instruments: unknown[]): Promise<MarketQuote[]> {
    if (
      instruments.length === 0 ||
      instruments.length > 3000 ||
      instruments.some(
        (instrument) =>
          typeof instrument !== 'string' ||
          instrument.length > 100 ||
          !/^(NSE|BSE):[A-Z0-9][A-Z0-9 .&_-]*$/.test(instrument),
      )
    ) {
      throw new BadRequestException(
        'Use an instrument such as NSE:TCS or NSE:NIFTY 50.',
      );
    }

    const symbols = instruments.filter(
      (instrument): instrument is string => typeof instrument === 'string',
    );
    if (new Set(symbols).size !== symbols.length) {
      throw new BadRequestException('Duplicate instruments are not allowed.');
    }

    const client = this.auth.marketDataClient();
    let quotes: Awaited<ReturnType<typeof client.getLTP>>;
    try {
      quotes = await client.getLTP(symbols);
    } catch (error: unknown) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'error_type' in error &&
        error.error_type === 'TokenException'
      ) {
        this.auth.expireMarketDataSession(client);
        throw new UnauthorizedException(
          'Kite session expired or was invalidated. Authenticate at /kite/login again.',
        );
      }
      this.logger.error('Kite quote request failed');
      throw new BadGatewayException(
        'Kite quote request failed. Check your connection and session.',
      );
    }

    if (!quotes || typeof quotes !== 'object') {
      this.logger.error('Kite returned an invalid quote response');
      throw new BadGatewayException('Kite returned an invalid quote response.');
    }

    const fetchedAt = new Date().toISOString();
    return symbols.map((instrument) => {
      const quote = quotes[instrument];
      if (!quote) {
        throw new NotFoundException(
          `Instrument ${instrument} not found in Kite quote response.`,
        );
      }
      if (
        !Number.isSafeInteger(quote.instrument_token) ||
        quote.instrument_token <= 0 ||
        !Number.isFinite(quote.last_price) ||
        quote.last_price < 0
      ) {
        this.logger.error('Kite returned an invalid quote');
        throw new BadGatewayException('Kite returned an invalid quote.');
      }
      return {
        instrument,
        instrumentToken: quote.instrument_token,
        lastPrice: quote.last_price,
        fetchedAt,
      };
    });
  }

  /** Circuit limits from the Kite quote API; instruments Kite omits are left out. */
  async circuitLimits(
    instruments: readonly string[],
  ): Promise<Record<string, { upper: number; lower: number }>> {
    const client = this.auth.marketDataClient();
    const quotes = await client.getQuote([...instruments]);
    const limits: Record<string, { upper: number; lower: number }> = {};
    for (const instrument of instruments) {
      const quote = quotes?.[instrument];
      if (quote) {
        limits[instrument] = {
          upper: quote.upper_circuit_limit,
          lower: quote.lower_circuit_limit,
        };
      }
    }
    return limits;
  }

  /**
   * Pre-open prices for the scanner from the Kite quote API: after 09:08 the
   * last price is the pre-open discovered price. Instruments Kite omits, or
   * with no usable price, are left out.
   */
  async preOpenQuotes(instruments: readonly string[]): Promise<
    Record<
      string,
      {
        lastPrice: number;
        prevClose?: number;
        buyQty?: number;
        sellQty?: number;
      }
    >
  > {
    const client = this.auth.marketDataClient();
    const quotes = await client.getQuote([...instruments]);
    const result: Record<
      string,
      {
        lastPrice: number;
        prevClose?: number;
        buyQty?: number;
        sellQty?: number;
      }
    > = {};
    for (const instrument of instruments) {
      const quote = quotes?.[instrument];
      if (!quote || !(Number(quote.last_price) > 0)) continue;
      const prevClose = Number(quote.ohlc?.close);
      const buyQty = Number(quote.buy_quantity);
      const sellQty = Number(quote.sell_quantity);
      result[instrument] = {
        lastPrice: Number(quote.last_price),
        ...(prevClose > 0 ? { prevClose } : {}),
        ...(Number.isFinite(buyQty) && buyQty >= 0 ? { buyQty } : {}),
        ...(Number.isFinite(sellQty) && sellQty >= 0 ? { sellQty } : {}),
      };
    }
    return result;
  }

  // Fetched server-side so the Kite access token never leaves the backend.
  async referenceCandles(
    instrument: unknown,
    timeframe: unknown,
  ): Promise<ReferenceCandle[]> {
    if (timeframe !== '5m' && timeframe !== '15m') {
      throw new BadRequestException('Timeframe must be 5m or 15m');
    }
    const { instrumentToken } = await this.lastPrice(instrument);
    const client = this.auth.marketDataClient();
    const day = new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 10);

    let candles: Awaited<ReturnType<typeof client.getHistoricalData>>;
    try {
      candles = await client.getHistoricalData(
        instrumentToken,
        KITE_INTERVALS[timeframe],
        `${day} 09:15:00`,
        `${day} 15:29:59`,
      );
    } catch (error: unknown) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'error_type' in error &&
        error.error_type === 'TokenException'
      ) {
        this.auth.expireMarketDataSession(client);
        throw new UnauthorizedException(
          'Kite session expired or was invalidated. Authenticate at /kite/login again.',
        );
      }
      this.logger.error('Kite historical data request failed');
      throw new BadGatewayException(
        'Kite historical data request failed. Check the historical data subscription and session.',
      );
    }

    if (!Array.isArray(candles)) {
      throw new BadGatewayException('Kite returned invalid historical data.');
    }
    return candles.map(({ date, open, high, low, close, volume }) => {
      // The client may return the raw "+0530" offset, which Date cannot always parse.
      const start = new Date(
        typeof date === 'string'
          ? (date as string).replace(/([+-]\d\d)(\d\d)$/, '$1:$2')
          : date,
      );
      if (Number.isNaN(start.getTime())) {
        throw new BadGatewayException('Kite returned invalid historical data.');
      }
      return { start: start.toISOString(), open, high, low, close, volume };
    });
  }
}
