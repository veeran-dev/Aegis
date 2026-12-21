import {
  BadGatewayException,
  ConflictException,
  Injectable,
  Logger,
} from '@nestjs/common';
import WebSocket = require('ws');
import { KiteAuthService } from './kite-auth/kite-auth.service';
import { MarketDataService } from './market-data.service';

type MarketDepth = { quantity: number; price: number; orders: number };
type MarketQuoteData = {
  ohlc: { open: number; high: number; low: number; close: number };
  changePercent: number | null;
  lastTradedQuantity: number | null;
  averageTradedPrice: number | null;
  volumeTraded: number | null;
  totalBuyQuantity: number | null;
  totalSellQuantity: number | null;
};

export type StreamEvent =
  | { type: 'status'; status: string }
  | {
      type: 'tick';
      instrument: string;
      instrumentToken: number;
      lastPrice: number;
      receivedAt: string;
      exchangeTimestamp: string | null;
      tradable: boolean;
      mode: 'ltp' | 'quote' | 'full';
      quote: MarketQuoteData | null;
      lastTradeTimestamp: string | null;
      openInterest: { current: number; dayHigh: number; dayLow: number } | null;
      depth: { buy: MarketDepth[]; sell: MarketDepth[] } | null;
    };

/** A connection up at least this long counts as healthy. */
const STABLE_CONNECTION_MS = 30_000;
/** Longest wait between reconnect attempts. */
const MAX_BACKOFF_MS = 30_000;
/** Stop only after failing to reconnect for this long without a break. */
const GIVE_UP_AFTER_MS = 30 * 60_000;
/** Log loudly once reconnects have failed this many times in a row. */
const ALERT_AFTER_ATTEMPTS = 6;

@Injectable()
export class KiteStreamService {
  private readonly logger = new Logger(KiteStreamService.name);
  private active = false;

  constructor(
    private readonly auth: KiteAuthService,
    private readonly marketData: MarketDataService,
  ) {}

  async open(
    instruments: unknown[],
    emit: (event: StreamEvent) => void,
    complete: () => void,
  ): Promise<() => void> {
    if (this.active) {
      throw new ConflictException('A market-data stream is already active.');
    }
    this.active = true;
    try {
      const quotes = await this.marketData.lastPrices(instruments);
      const instrumentsByToken = new Map(
        quotes.map((quote) => [quote.instrumentToken, quote.instrument]),
      );
      if (instrumentsByToken.size !== quotes.length) {
        throw new BadGatewayException(
          'Kite returned duplicate instrument tokens.',
        );
      }
      const credentials = this.auth.streamCredentials();
      return this.connect(instrumentsByToken, credentials, emit, complete);
    } catch (error) {
      this.active = false;
      throw error;
    }
  }

  private connect(
    instrumentsByToken: Map<number, string>,
    credentials: { apiKey: string; accessToken: string },
    emit: (event: StreamEvent) => void,
    complete: () => void,
  ): () => void {
    let socket: WebSocket | undefined;
    let retryTimer: NodeJS.Timeout | undefined;
    let heartbeatTimer: NodeJS.Timeout | undefined;
    let stopped = false;
    let attempts = 0;
    let lastMessage = 0;
    let connectedAt = 0;
    /** Start of the current run of failed connections (0 while healthy). */
    let failingSince = 0;

    const stop = () => {
      if (stopped) return;
      stopped = true;
      this.active = false;
      if (retryTimer) clearTimeout(retryTimer);
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      if (socket && socket.readyState !== WebSocket.CLOSED) socket.terminate();
    };

    const finish = (status: string) => {
      if (stopped) return;
      emit({ type: 'status', status });
      stop();
      complete();
    };

    const connect = () => {
      if (stopped) return;
      emit({
        type: 'status',
        status: attempts ? 'reconnecting' : 'connecting',
      });
      const url = new URL('wss://ws.kite.trade/');
      url.searchParams.set('api_key', credentials.apiKey);
      url.searchParams.set('access_token', credentials.accessToken);
      const current = new WebSocket(url, {
        handshakeTimeout: 10_000,
        headers: { 'X-Kite-Version': '3' },
      });
      socket = current;

      current.on('open', () => {
        if (stopped) return;
        connectedAt = Date.now();
        lastMessage = Date.now();
        const tokens = [...instrumentsByToken.keys()];
        current.send(JSON.stringify({ a: 'subscribe', v: tokens }));
        current.send(JSON.stringify({ a: 'mode', v: ['full', tokens] }));
        emit({ type: 'status', status: 'connected' });
        heartbeatTimer = setInterval(() => {
          if (Date.now() - lastMessage > 30_000) {
            this.logger.warn('Kite stream heartbeat timed out');
            current.terminate();
          }
        }, 10_000);
      });

      current.on('message', (data: WebSocket.RawData, isBinary: boolean) => {
        if (stopped) return;
        lastMessage = Date.now();
        if (!isBinary) {
          try {
            const message: unknown = JSON.parse(data.toString());
            if (
              typeof message === 'object' &&
              message !== null &&
              'type' in message &&
              message.type === 'error'
            ) {
              this.logger.error('Kite reported a stream error');
              finish('broker_error');
            }
          } catch {
            this.logger.error('Kite sent an invalid stream message');
            finish('invalid_message');
          }
          return;
        }

        const bytes = Array.isArray(data)
          ? Buffer.concat(data)
          : Buffer.isBuffer(data)
          ? data
          : Buffer.from(data);
        if (bytes.length === 1) return;
        try {
          for (const tick of this.parseTicks(bytes, instrumentsByToken)) {
            emit({
              type: 'tick',
              ...tick,
              receivedAt: new Date().toISOString(),
            });
          }
        } catch {
          this.logger.error('Kite sent an invalid market-data frame');
          finish('invalid_frame');
        }
      });

      current.on('unexpected-response', (_request, response) => {
        response.resume();
        this.logger.error(
          `Kite stream handshake failed: HTTP ${response.statusCode}`,
        );
        if (response.statusCode === 401 || response.statusCode === 403) {
          finish('authorization_rejected');
        } else {
          current.terminate();
        }
      });
      current.on('error', () => {
        this.logger.warn('Kite stream connection error');
      });
      current.on('close', () => {
        if (heartbeatTimer) clearInterval(heartbeatTimer);
        heartbeatTimer = undefined;
        if (stopped) return;
        emit({ type: 'status', status: 'disconnected' });
        const now = Date.now();
        // A connection that stayed up for a while was healthy: start over.
        if (connectedAt && now - connectedAt >= STABLE_CONNECTION_MS) {
          attempts = 0;
          failingSince = 0;
        }
        connectedAt = 0;
        if (!failingSince) failingSince = now;
        attempts += 1;
        // Keep retrying through ordinary network drops (an unattended run must
        // survive a router reboot). Only a long, unbroken outage stops the
        // stream; a rejected token stops it at once (authorization_rejected).
        if (now - failingSince >= GIVE_UP_AFTER_MS) {
          this.logger.error(
            `Kite stream could not reconnect for ${Math.round(
              GIVE_UP_AFTER_MS / 60_000,
            )} minutes; stopping. Log in again at /kite/login.`,
          );
          finish('retries_exhausted');
          return;
        }
        if (attempts === ALERT_AFTER_ATTEMPTS) {
          this.logger.error(
            'Kite stream keeps failing to reconnect; still retrying.',
          );
        }
        retryTimer = setTimeout(
          connect,
          Math.min(1000 * 2 ** (attempts - 1), MAX_BACKOFF_MS),
        );
      });
    };

    connect();
    return stop;
  }

  private parseTicks(
    frame: Buffer,
    instrumentsByToken: Map<number, string>,
  ): Array<
    Omit<Extract<StreamEvent, { type: 'tick' }>, 'type' | 'receivedAt'>
  > {
    if (frame.length < 2) throw new Error('Missing packet count');
    const count = frame.readUInt16BE(0);
    const ticks: Array<
      Omit<Extract<StreamEvent, { type: 'tick' }>, 'type' | 'receivedAt'>
    > = [];
    let offset = 2;
    for (let i = 0; i < count; i += 1) {
      if (offset + 2 > frame.length) throw new Error('Missing packet length');
      const length = frame.readUInt16BE(offset);
      offset += 2;
      if (
        ![8, 28, 32, 44, 184].includes(length) ||
        offset + length > frame.length
      ) {
        throw new Error('Invalid packet length');
      }
      const instrumentToken = frame.readUInt32BE(offset);
      const instrument = instrumentsByToken.get(instrumentToken);
      if (instrument) {
        const timestampOffset = length === 184 ? 60 : length === 32 ? 28 : null;
        const seconds =
          timestampOffset === null
            ? 0
            : frame.readUInt32BE(offset + timestampOffset);
        const milliseconds = seconds * 1000;
        if (
          seconds !== 0 &&
          (milliseconds < 946684800000 || milliseconds > Date.now() + 60000)
        ) {
          throw new Error('Invalid exchange timestamp');
        }
        const equity = length === 44 || length === 184;
        const index = length === 28 || length === 32;
        const segment = instrumentToken & 0xff;
        const divisor = segment === 3 ? 10000000 : segment === 6 ? 10000 : 100;
        const number = (position: number) =>
          frame.readUInt32BE(offset + position);
        const price = (position: number) => number(position) / divisor;
        const timestamp = (position: number): string | null => {
          const value = number(position);
          return value === 0 ? null : new Date(value * 1000).toISOString();
        };
        const depth = (start: number): MarketDepth[] =>
          Array.from({ length: 5 }, (_, i) => {
            const position = offset + start + i * 12;
            return {
              quantity: frame.readUInt32BE(position),
              price: frame.readUInt32BE(position + 4) / divisor,
              orders: frame.readUInt16BE(position + 8),
            };
          });
        ticks.push({
          instrument,
          instrumentToken,
          lastPrice: price(4),
          exchangeTimestamp:
            seconds === 0 ? null : new Date(milliseconds).toISOString(),
          tradable: segment !== 9,
          mode:
            length === 8
              ? 'ltp'
              : length === 32 || length === 184
              ? 'full'
              : 'quote',
          quote:
            equity || index
              ? {
                  ohlc: equity
                    ? {
                        open: price(28),
                        high: price(32),
                        low: price(36),
                        close: price(40),
                      }
                    : {
                        open: price(16),
                        high: price(8),
                        low: price(12),
                        close: price(20),
                      },
                  changePercent:
                    price(equity ? 40 : 20) === 0
                      ? null
                      : ((price(4) - price(equity ? 40 : 20)) * 100) /
                        price(equity ? 40 : 20),
                  lastTradedQuantity: equity ? number(8) : null,
                  averageTradedPrice: equity ? price(12) : null,
                  volumeTraded: equity ? number(16) : null,
                  totalBuyQuantity: equity ? number(20) : null,
                  totalSellQuantity: equity ? number(24) : null,
                }
              : null,
          lastTradeTimestamp: length === 184 ? timestamp(44) : null,
          openInterest:
            length === 184
              ? { current: number(48), dayHigh: number(52), dayLow: number(56) }
              : null,
          depth: length === 184 ? { buy: depth(64), sell: depth(124) } : null,
        });
      }
      offset += length;
    }
    if (offset !== frame.length) throw new Error('Trailing frame data');
    return ticks;
  }
}
