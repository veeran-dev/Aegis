import {
  BadGatewayException,
  BadRequestException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { get } from 'http';
import { KiteAuthService } from './kite-auth/kite-auth.service';
import { MarketDataCollector } from './market-data-collector.service';
import { MarketDataController } from './market-data.controller';
import { MarketDataService } from './market-data.service';
import { CandleService } from './candle.service';

describe('MarketDataService', () => {
  let service: MarketDataService;
  const getLTP = jest.fn();
  const getHistoricalData = jest.fn();
  const marketDataClient = jest.fn();
  const expireMarketDataSession = jest.fn();

  beforeEach(async () => {
    jest.resetAllMocks();
    marketDataClient.mockReturnValue({ getLTP, getHistoricalData });
    const module = await Test.createTestingModule({
      providers: [
        MarketDataService,
        {
          provide: KiteAuthService,
          useValue: { marketDataClient, expireMarketDataSession },
        },
      ],
    }).compile();
    service = module.get(MarketDataService);
  });

  it('returns a normalized quote with its retrieval time', async () => {
    getLTP.mockResolvedValue({
      'NSE:TCS': { instrument_token: 123, last_price: 3456.7 },
    });

    const quote = await service.lastPrice('NSE:TCS');
    expect(getLTP).toHaveBeenCalledWith(['NSE:TCS']);
    expect(quote).toEqual({
      instrument: 'NSE:TCS',
      instrumentToken: 123,
      lastPrice: 3456.7,
      fetchedAt: expect.any(String),
    });
    expect(Number.isNaN(Date.parse(quote.fetchedAt))).toBe(false);
  });

  it('returns Kite reference candles without exposing credentials', async () => {
    getLTP.mockResolvedValue({
      'NSE:TCS': { instrument_token: 123, last_price: 100 },
    });
    getHistoricalData.mockResolvedValue([
      {
        date: '2026-12-17T09:15:00+0530',
        open: 1,
        high: 2,
        low: 0.5,
        close: 1.5,
        volume: 10,
      },
    ]);

    await expect(service.referenceCandles('NSE:TCS', '5m')).resolves.toEqual([
      {
        start: '2026-12-17T03:45:00.000Z',
        open: 1,
        high: 2,
        low: 0.5,
        close: 1.5,
        volume: 10,
      },
    ]);
    expect(getHistoricalData).toHaveBeenCalledWith(
      123,
      '5minute',
      expect.stringMatching(/ 09:15:00$/),
      expect.stringMatching(/ 15:29:59$/),
    );
    await expect(
      service.referenceCandles('NSE:TCS', '1m'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects invalid instruments and requests without a session', async () => {
    await expect(service.lastPrice('invalid')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    marketDataClient.mockImplementation(() => {
      throw new UnauthorizedException();
    });
    await expect(service.lastPrice('NSE:TCS')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(getLTP).not.toHaveBeenCalled();
  });

  it('surfaces missing, malformed, and failed broker responses', async () => {
    getLTP.mockResolvedValueOnce({});
    await expect(service.lastPrice('NSE:TCS')).rejects.toBeInstanceOf(
      NotFoundException,
    );

    getLTP.mockResolvedValueOnce({
      'NSE:TCS': { instrument_token: 123, last_price: NaN },
    });

    await expect(service.lastPrice('NSE:TCS')).rejects.toBeInstanceOf(
      BadGatewayException,
    );

    getLTP.mockRejectedValueOnce(new Error('sensitive broker response'));
    await expect(service.lastPrice('NSE:TCS')).rejects.toBeInstanceOf(
      BadGatewayException,
    );
  });

  it('requires reauthentication when Kite rejects an expired session', async () => {
    const client = { getLTP };
    marketDataClient.mockReturnValue(client);
    getLTP.mockRejectedValue({ error_type: 'TokenException' });

    await expect(service.lastPrice('NSE:TCS')).rejects.toThrow(
      UnauthorizedException,
    );
    expect(expireMarketDataSession).toHaveBeenCalledWith(client);
  });

  it('serves the requested snapshot without caching', async () => {
    getLTP.mockResolvedValue({
      'NSE:TCS': { instrument_token: 123, last_price: 3456.7 },
    });
    const module = await Test.createTestingModule({
      controllers: [MarketDataController],
      providers: [
        MarketDataService,
        { provide: CandleService, useValue: {} },
        { provide: MarketDataCollector, useValue: {} },
        {
          provide: KiteAuthService,
          useValue: { marketDataClient, expireMarketDataSession },
        },
      ],
    }).compile();
    const app = module.createNestApplication();
    await app.init();
    try {
      const response = await request(app.getHttpServer())
        .get('/market-data/ltp')
        .query({ instrument: 'NSE:TCS' });
      expect(response.status).toBe(200);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.body.instrument).toBe('NSE:TCS');
      expect(response.body.lastPrice).toBe(3456.7);
    } finally {
      await app.close();
    }
  });

  it('serves connection status as a server-sent event', async () => {
    let resolveClosed: () => void = () => undefined;
    const closed = new Promise<void>((resolve) => {
      resolveClosed = resolve;
    });
    const unsubscribe = jest.fn(() => resolveClosed());
    const subscribe = jest.fn(
      (emit: (event: { type: string; status: string }) => void) => {
        emit({ type: 'status', status: 'connected' });
        return unsubscribe;
      },
    );
    const collector = {
      subscribe,
      getStatus: () => ({ watchlist: ['NSE:TCS'] }),
    };
    const module = await Test.createTestingModule({
      controllers: [MarketDataController],
      providers: [
        { provide: MarketDataService, useValue: {} },
        { provide: CandleService, useValue: {} },
        { provide: MarketDataCollector, useValue: collector },
      ],
    }).compile();
    const app = module.createNestApplication();
    await app.listen(0, '127.0.0.1');
    try {
      const url = await app.getUrl();
      const body = await new Promise<string>((resolve, reject) => {
        const client = get(
          `${url}/market-data/stream?instrument=NSE%3ATCS`,
          (response) => {
            expect(response.statusCode).toBe(200);
            expect(response.headers['content-type']).toContain(
              'text/event-stream',
            );
            response.once('data', (data: Buffer) => {
              resolve(data.toString());
              response.destroy();
            });
          },
        );
        client.on('error', reject);
      });
      expect(body).toContain('data: {"type":"status","status":"connected"}');
      await closed;
      expect(unsubscribe).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });
});
