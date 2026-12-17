import {
  BadGatewayException,
  BadRequestException,
  UnauthorizedException,
} from '@nestjs/common';
import { KiteAuthService } from './kite-auth.service';

const mockGenerateSession = jest.fn();
const mockSetAccessToken = jest.fn();

jest.mock('kiteconnect', () => ({
  KiteConnect: jest.fn().mockImplementation(() => ({
    getLoginURL: () => 'https://kite.example/login?v=3',
    generateSession: mockGenerateSession,
    setAccessToken: mockSetAccessToken,
  })),
}));

describe('KiteAuthService', () => {
  let service: KiteAuthService;
  const originalKey = process.env.KITE_API_KEY;
  const originalSecret = process.env.KITE_API_SECRET;

  beforeEach(() => {
    process.env.KITE_API_KEY = 'test-key';
    process.env.KITE_API_SECRET = 'test-secret';
    jest.clearAllMocks();
    service = new KiteAuthService();
  });

  afterAll(() => {
    if (originalKey === undefined) delete process.env.KITE_API_KEY;
    else process.env.KITE_API_KEY = originalKey;
    if (originalSecret === undefined) delete process.env.KITE_API_SECRET;
    else process.env.KITE_API_SECRET = originalSecret;
  });

  function startLogin(): string {
    const url = new URL(service.loginUrl());
    const redirectParams = url.searchParams.get('redirect_params');
    if (!redirectParams) throw new Error('Missing redirect parameters');
    const state = new URLSearchParams(redirectParams).get('state');
    if (!state) throw new Error('Missing login state');
    return state;
  }

  it('exchanges a valid callback once', async () => {
    mockGenerateSession.mockResolvedValue({
      access_token: 'test-access-token',
    });
    const state = startLogin();

    await service.completeLogin(state, 'test-request-token', 'success');

    expect(mockGenerateSession).toHaveBeenCalledWith(
      'test-request-token',
      'test-secret',
    );
    expect(mockSetAccessToken).toHaveBeenCalledWith('test-access-token');
    await expect(
      service.completeLogin(state, 'test-request-token', 'success'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('preserves the current session when a new login fails', async () => {
    expect(() => service.marketDataClient()).toThrow(UnauthorizedException);
    mockGenerateSession.mockResolvedValue({
      access_token: 'test-access-token',
    });
    const state = startLogin();
    await service.completeLogin(state, 'test-request-token', 'success');

    const originalClient = service.marketDataClient();
    const newState = startLogin();
    expect(service.marketDataClient()).toBe(originalClient);
    mockGenerateSession.mockRejectedValueOnce(new Error('exchange failure'));
    await expect(
      service.completeLogin(newState, 'test-request-token', 'success'),
    ).rejects.toBeInstanceOf(BadGatewayException);
    expect(service.marketDataClient()).toBe(originalClient);
  });

  it('does not let an old request invalidate a replacement session', async () => {
    mockGenerateSession.mockResolvedValue({
      access_token: 'test-access-token',
    });
    const firstState = startLogin();
    await service.completeLogin(firstState, 'first-token', 'success');
    const oldClient = service.marketDataClient();

    const secondState = startLogin();
    await service.completeLogin(secondState, 'second-token', 'success');
    const replacement = service.marketDataClient();
    expect(replacement).not.toBe(oldClient);

    service.expireMarketDataSession(oldClient);
    expect(service.marketDataClient()).toBe(replacement);
    service.expireMarketDataSession(replacement);
    expect(() => service.marketDataClient()).toThrow(UnauthorizedException);
  });

  it('rejects invalid and expired login states without exchanging tokens', async () => {
    const state = startLogin();
    await expect(
      service.completeLogin('wrong-state', 'test-request-token', 'success'),
    ).rejects.toBeInstanceOf(BadRequestException);

    const now = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 300_001);
    await expect(
      service.completeLogin(state, 'test-request-token', 'success'),
    ).rejects.toBeInstanceOf(BadRequestException);
    now.mockRestore();
    expect(mockGenerateSession).not.toHaveBeenCalled();
  });

  it('surfaces token exchange failures without exposing the error', async () => {
    mockGenerateSession.mockRejectedValue(new Error('sensitive response'));
    const state = startLogin();
    await expect(
      service.completeLogin(state, 'test-request-token', 'success'),
    ).rejects.toBeInstanceOf(BadGatewayException);
    expect(mockSetAccessToken).not.toHaveBeenCalled();
  });
});
