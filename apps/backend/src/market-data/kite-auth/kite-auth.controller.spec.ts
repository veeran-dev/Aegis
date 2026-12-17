import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { KiteAuthController } from './kite-auth.controller';
import { KiteAuthService } from './kite-auth.service';
import { MarketDataCollector } from '../market-data-collector.service';

describe('KiteAuthController', () => {
  let app: INestApplication;
  const auth = {
    loginUrl: jest.fn().mockReturnValue('https://kite.example/login'),
    completeLogin: jest.fn().mockResolvedValue(undefined),
  };
  const collector = { start: jest.fn().mockResolvedValue(undefined) };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      controllers: [KiteAuthController],
      providers: [
        { provide: KiteAuthService, useValue: auth },
        { provide: MarketDataCollector, useValue: collector },
      ],
    }).compile();

    app = module.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('redirects to the login URL', async () => {
    const response = await request(app.getHttpServer()).get('/kite/login');
    expect(response.status).toBe(302);
    expect(response.headers.location).toBe('https://kite.example/login');
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('removes callback parameters from the final URL', async () => {
    const response = await request(app.getHttpServer())
      .get('/kite/callback')
      .query({
        state: 'test-state',
        request_token: 'test-token',
        status: 'success',
      });

    expect(auth.completeLogin).toHaveBeenCalledWith(
      'test-state',
      'test-token',
      'success',
    );
    expect(collector.start).toHaveBeenCalled();
    expect(response.status).toBe(303);
    expect(response.headers.location).toBe('/kite/login-complete');
    expect(response.headers['referrer-policy']).toBe('no-referrer');
    expect(response.headers['cache-control']).toBe('no-store');
  });
});
