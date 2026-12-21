import { ConflictException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { EventEmitter } from 'events';
import { KiteAuthService } from './kite-auth/kite-auth.service';
import { KiteStreamService } from './kite-stream.service';
import { MarketDataService } from './market-data.service';

type MockSocket = EventEmitter & {
  readyState: number;
  send: jest.Mock;
  terminate: jest.Mock;
};
const mockSockets: MockSocket[] = [];

jest.mock('ws', () => {
  const { EventEmitter: Emitter } =
    jest.requireActual<typeof import('events')>('events');
  return class extends Emitter {
    static CLOSED = 3;
    readyState = 1;
    send = jest.fn();
    terminate = jest.fn(() => {
      this.readyState = 3;
      this.emit('close');
    });

    constructor() {
      super();
      mockSockets.push(this);
    }
  };
});

describe('KiteStreamService', () => {
  let service: KiteStreamService;
  const lastPrices = jest.fn();
  const streamCredentials = jest.fn();
  const emit = jest.fn();
  const complete = jest.fn();

  beforeEach(async () => {
    jest.useFakeTimers({ doNotFake: ['performance'] });
    jest.clearAllMocks();
    mockSockets.length = 0;
    lastPrices.mockResolvedValue([
      {
        instrument: 'NSE:TCS',
        instrumentToken: 123,
        lastPrice: 100,
      },
    ]);
    streamCredentials.mockReturnValue({
      apiKey: 'test-key',
      accessToken: 'test-token',
    });
    const module = await Test.createTestingModule({
      providers: [
        KiteStreamService,
        { provide: KiteAuthService, useValue: { streamCredentials } },
        { provide: MarketDataService, useValue: { lastPrices } },
      ],
    }).compile();
    service = module.get(KiteStreamService);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  function frame(packets: Array<{ token: number; paise: number }>): Buffer {
    const buffer = Buffer.alloc(2 + packets.length * 10);
    buffer.writeUInt16BE(packets.length);
    packets.forEach((packet, index) => {
      const offset = 2 + index * 10;
      buffer.writeUInt16BE(8, offset);
      buffer.writeUInt32BE(packet.token, offset + 2);
      buffer.writeUInt32BE(packet.paise, offset + 6);
    });
    return buffer;
  }

  it('subscribes and emits normalized ticks while ignoring heartbeats', async () => {
    const stop = await service.open(['NSE:TCS'], emit, complete);
    const socket = mockSockets[0];
    socket.emit('open');
    expect(socket.send).toHaveBeenNthCalledWith(
      1,
      JSON.stringify({ a: 'subscribe', v: [123] }),
    );
    expect(socket.send).toHaveBeenNthCalledWith(
      2,
      JSON.stringify({ a: 'mode', v: ['full', [123]] }),
    );

    socket.emit('message', Buffer.from([0]), true);
    socket.emit(
      'message',
      frame([
        { token: 123, paise: 263012 },
        { token: 999, paise: 100 },
      ]),
      true,
    );
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'tick',
        instrument: 'NSE:TCS',
        instrumentToken: 123,
        lastPrice: 2630.12,
        receivedAt: expect.any(String),
        exchangeTimestamp: null,
      }),
    );
    expect(emit).toHaveBeenCalledTimes(3);
    stop();
    expect(socket.terminate).toHaveBeenCalled();
  });

  it('reports malformed frames without emitting partial ticks', async () => {
    await service.open(['NSE:TCS'], emit, complete);
    const socket = mockSockets[0];
    socket.emit('open');
    const malformed = Buffer.concat([
      frame([{ token: 123, paise: 100 }]),
      Buffer.from([0]),
    ]);
    socket.emit('message', malformed, true);

    expect(emit).toHaveBeenLastCalledWith({
      type: 'status',
      status: 'invalid_frame',
    });
    expect(emit).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'tick' }),
    );
    expect(complete).toHaveBeenCalled();
  });

  it('parses exchange timestamps for stocks and indices', async () => {
    lastPrices.mockResolvedValue([
      { instrument: 'NSE:TCS', instrumentToken: 123 },
      { instrument: 'NSE:NIFTY 50', instrumentToken: 456 },
    ]);
    const stop = await service.open(
      ['NSE:TCS', 'NSE:NIFTY 50'],
      emit,
      complete,
    );
    const socket = mockSockets[0];
    socket.emit('open');
    const seconds = Math.floor(Date.now() / 1000);
    const data = Buffer.alloc(2 + 2 + 184 + 2 + 32);
    data.writeUInt16BE(2, 0);
    data.writeUInt16BE(184, 2);
    data.writeUInt32BE(123, 4);
    data.writeUInt32BE(12345, 8);
    data.writeUInt32BE(seconds, 64);
    data.writeUInt16BE(32, 188);
    data.writeUInt32BE(456, 190);
    data.writeUInt32BE(45678, 194);
    data.writeUInt32BE(seconds, 218);
    socket.emit('message', data, true);

    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'tick',
        instrument: 'NSE:TCS',
        lastPrice: 123.45,
        exchangeTimestamp: new Date(seconds * 1000).toISOString(),
      }),
    );
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'tick',
        instrument: 'NSE:NIFTY 50',
        lastPrice: 456.78,
        exchangeTimestamp: new Date(seconds * 1000).toISOString(),
      }),
    );
    stop();
  });

  it('decodes full stock quote, volume and market depth', async () => {
    const stop = await service.open(['NSE:TCS'], emit, complete);
    const socket = mockSockets[0];
    socket.emit('open');
    const data = Buffer.alloc(188);
    data.writeUInt16BE(1, 0);
    data.writeUInt16BE(184, 2);
    const packet = data.subarray(4);
    packet.writeUInt32BE(123, 0);
    packet.writeUInt32BE(12345, 4);
    packet.writeUInt32BE(7, 8);
    packet.writeUInt32BE(12300, 12);
    packet.writeUInt32BE(10000, 16);
    packet.writeUInt32BE(2000, 20);
    packet.writeUInt32BE(3000, 24);
    packet.writeUInt32BE(12000, 28);
    packet.writeUInt32BE(12500, 32);
    packet.writeUInt32BE(11900, 36);
    packet.writeUInt32BE(12100, 40);
    const seconds = Math.floor(Date.now() / 1000);
    packet.writeUInt32BE(seconds, 44);
    packet.writeUInt32BE(seconds, 60);
    packet.writeUInt32BE(150, 64);
    packet.writeUInt32BE(12340, 68);
    packet.writeUInt16BE(3, 72);
    packet.writeUInt32BE(250, 124);
    packet.writeUInt32BE(12350, 128);
    packet.writeUInt16BE(4, 132);
    socket.emit('message', data, true);

    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'tick',
        mode: 'full',
        lastTradeTimestamp: new Date(seconds * 1000).toISOString(),
        quote: {
          ohlc: { open: 120, high: 125, low: 119, close: 121 },
          changePercent: expect.closeTo((2.45 * 100) / 121),
          lastTradedQuantity: 7,
          averageTradedPrice: 123,
          volumeTraded: 10000,
          totalBuyQuantity: 2000,
          totalSellQuantity: 3000,
        },
        depth: {
          buy: expect.arrayContaining([
            { quantity: 150, price: 123.4, orders: 3 },
          ]),
          sell: expect.arrayContaining([
            { quantity: 250, price: 123.5, orders: 4 },
          ]),
        },
      }),
    );
    stop();
  });

  it('rejects exchange timestamps too far in the future', async () => {
    await service.open(['NSE:TCS'], emit, complete);
    const socket = mockSockets[0];
    socket.emit('open');
    const data = Buffer.alloc(188);
    data.writeUInt16BE(1, 0);
    data.writeUInt16BE(184, 2);
    data.writeUInt32BE(123, 4);
    data.writeUInt32BE(Math.floor((Date.now() + 61_000) / 1000), 64);
    socket.emit('message', data, true);
    expect(emit).toHaveBeenLastCalledWith({
      type: 'status',
      status: 'invalid_frame',
    });
    expect(complete).toHaveBeenCalled();
  });

  it('reconnects after a disconnect and cancels retries on stop', async () => {
    const stop = await service.open(['NSE:TCS'], emit, complete);
    mockSockets[0].emit('open');
    mockSockets[0].emit('close');
    expect(emit).toHaveBeenLastCalledWith({
      type: 'status',
      status: 'disconnected',
    });

    jest.advanceTimersByTime(1000);
    expect(mockSockets).toHaveLength(2);
    mockSockets[1].emit('open');
    expect(mockSockets[1].send).toHaveBeenCalledTimes(2);
    mockSockets[1].emit('close');
    stop();
    jest.runOnlyPendingTimers();
    expect(mockSockets).toHaveLength(2);
  });

  it('keeps retrying through short outages instead of giving up after a few tries', async () => {
    await service.open(['NSE:TCS'], emit, complete);
    // Ten fast failures (well past the old limit of five) within ~4 minutes.
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const socket = mockSockets[attempt];
      socket.emit('open');
      socket.emit('close');
      jest.advanceTimersByTime(Math.min(1000 * 2 ** attempt, 30_000));
    }
    expect(complete).not.toHaveBeenCalled();
    expect(mockSockets.length).toBeGreaterThan(10);
  });

  it('caps the reconnect delay at 30 seconds', async () => {
    await service.open(['NSE:TCS'], emit, complete);
    for (let attempt = 0; attempt < 8; attempt += 1) {
      mockSockets[attempt].emit('open');
      mockSockets[attempt].emit('close');
      jest.advanceTimersByTime(Math.min(1000 * 2 ** attempt, 30_000));
    }
    const before = mockSockets.length;
    mockSockets[before - 1].emit('open');
    mockSockets[before - 1].emit('close');
    jest.advanceTimersByTime(29_999);
    expect(mockSockets).toHaveLength(before);
    jest.advanceTimersByTime(1);
    expect(mockSockets).toHaveLength(before + 1);
  });

  it('stops after 30 minutes without a stable connection', async () => {
    await service.open(['NSE:TCS'], emit, complete);
    let i = 0;
    while (!complete.mock.calls.length && i < 200) {
      const socket = mockSockets[i];
      socket.emit('open');
      socket.emit('close');
      jest.advanceTimersByTime(30_000);
      i += 1;
    }
    expect(emit).toHaveBeenLastCalledWith({
      type: 'status',
      status: 'retries_exhausted',
    });
    expect(complete).toHaveBeenCalled();
    // ~60 attempts at a 30 s cap ≈ 30 minutes, not 5 attempts.
    expect(i).toBeGreaterThan(50);
  });

  it('resets the outage clock after a connection that stayed up', async () => {
    await service.open(['NSE:TCS'], emit, complete);
    for (let cycle = 0; cycle < 3; cycle += 1) {
      // 25 minutes of failures...
      for (let k = 0; k < 50; k += 1) {
        const socket = mockSockets[mockSockets.length - 1];
        socket.emit('open');
        socket.emit('close');
        jest.advanceTimersByTime(30_000);
      }
      // ...then one healthy connection.
      const healthy = mockSockets[mockSockets.length - 1];
      healthy.emit('open');
      jest.advanceTimersByTime(31_000);
      healthy.emit('close');
      jest.advanceTimersByTime(1_000);
    }
    expect(complete).not.toHaveBeenCalled();
  });

  it('limits concurrent streams and releases the slot on close', async () => {
    const stop = await service.open(['NSE:TCS'], emit, complete);
    await expect(
      service.open(['NSE:TCS'], emit, complete),
    ).rejects.toBeInstanceOf(ConflictException);
    stop();
    const stopNext = await service.open(['NSE:TCS'], emit, complete);
    stopNext();
  });

  it('releases the stream slot when preflight fails', async () => {
    lastPrices.mockRejectedValueOnce(new Error('quote unavailable'));
    await expect(service.open(['NSE:TCS'], emit, complete)).rejects.toThrow(
      'quote unavailable',
    );
    const stop = await service.open(['NSE:TCS'], emit, complete);
    stop();
  });

  it('disconnects and retries when broker heartbeats stop', async () => {
    const stop = await service.open(['NSE:TCS'], emit, complete);
    const socket = mockSockets[0];
    socket.emit('open');
    jest.advanceTimersByTime(40_000);
    expect(socket.terminate).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenLastCalledWith({
      type: 'status',
      status: 'disconnected',
    });
    stop();
  });

  it('surfaces rejected WebSocket authorization without retrying', async () => {
    await service.open(['NSE:TCS'], emit, complete);
    mockSockets[0].emit(
      'unexpected-response',
      {},
      {
        statusCode: 403,
        resume: jest.fn(),
      },
    );
    expect(emit).toHaveBeenLastCalledWith({
      type: 'status',
      status: 'authorization_rejected',
    });
    expect(complete).toHaveBeenCalled();
    jest.runOnlyPendingTimers();
    expect(mockSockets).toHaveLength(1);
  });
});
