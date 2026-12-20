import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { randomBytes } from 'crypto';
import { Connect, KiteConnect } from 'kiteconnect';

export type MarketDataClient = Pick<
  Connect,
  'getLTP' | 'getQuote' | 'getHistoricalData' | 'getInstruments'
>;

@Injectable()
export class KiteAuthService {
  private readonly logger = new Logger(KiteAuthService.name);
  private client?: Connect;
  private authenticatedSession?: {
    client: Connect;
    apiKey: string;
    accessToken: string;
  };
  private pending?: { state: string; expiresAt: number };

  loginUrl(): string {
    const apiKey = process.env.KITE_API_KEY;
    if (!apiKey || !process.env.KITE_API_SECRET) {
      throw new Error('Kite API credentials are not configured');
    }

    const client = new KiteConnect({ api_key: apiKey });
    this.client = client;
    const state = randomBytes(32).toString('hex');
    this.pending = { state, expiresAt: Date.now() + 5 * 60 * 1000 };

    const redirectParams = new URLSearchParams({ state }).toString();
    return `${client.getLoginURL()}&redirect_params=${encodeURIComponent(
      redirectParams,
    )}`;
  }

  async completeLogin(
    state: unknown,
    requestToken: unknown,
    status: unknown,
  ): Promise<void> {
    const pending = this.pending;
    const client = this.client;
    if (
      !pending ||
      Date.now() > pending.expiresAt ||
      typeof state !== 'string' ||
      state !== pending.state ||
      typeof requestToken !== 'string' ||
      !requestToken ||
      status !== 'success' ||
      !client
    ) {
      throw new BadRequestException(
        'Invalid or expired Kite login. Start again.',
      );
    }
    this.pending = undefined;

    const secret = process.env.KITE_API_SECRET;
    if (!secret) {
      throw new Error('Kite API secret is not configured');
    }

    let accessToken: string;
    try {
      const session = await client.generateSession(requestToken, secret);
      accessToken = session.access_token;
      if (!accessToken) {
        throw new Error('Missing access token');
      }
    } catch {
      this.logger.error('Kite token exchange failed');
      throw new BadGatewayException('Kite authentication failed. Start again.');
    }

    if (client !== this.client) {
      throw new BadRequestException('Kite login was superseded. Start again.');
    }
    client.setAccessToken(accessToken);
    const apiKey = process.env.KITE_API_KEY;
    if (!apiKey) {
      throw new Error('Kite API key is not configured');
    }
    this.authenticatedSession = { client, apiKey, accessToken };
  }

  marketDataClient(): MarketDataClient {
    if (!this.authenticatedSession) {
      throw new UnauthorizedException('Authenticate at /kite/login first.');
    }
    return this.authenticatedSession.client;
  }

  streamCredentials(): { apiKey: string; accessToken: string } {
    if (!this.authenticatedSession) {
      throw new UnauthorizedException('Authenticate at /kite/login first.');
    }
    const { apiKey, accessToken } = this.authenticatedSession;
    return { apiKey, accessToken };
  }

  expireMarketDataSession(client: MarketDataClient): void {
    if (client === this.authenticatedSession?.client) {
      this.authenticatedSession = undefined;
    }
  }
}
