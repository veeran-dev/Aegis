import { ServiceUnavailableException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { KiteStreamService, StreamEvent } from './kite-stream.service';
import {
  MarketDataCollector,
  CollectorEvent,
} from './market-data-collector.service';
import { MarketTickStore } from './market-tick.store';

describe('MarketDataCollector', () => {
  let collector: MarketDataCollector;
  let feedEvent: (event: StreamEvent) => void;
  const stop = jest.fn();
  const feed = { open: jest.fn() };
  const store = {
    ensureReady: jest.fn(),
    save: jest.fn(),
    close: jest.fn(),
  };
  const originalWatchlist = process.env.MARKET_DATA_WATCHLIST;
  const originalThreshold = process.env.MARKET_DATA_STALE_SECONDS;

  beforeEach(async () => {
    jest.useFakeTimers({ doNotFake: ['performance'] });
    jest.setSystemTime(new Date('2026-12-15T10:00:00Z'));
    jest.resetAllMocks();
    delete process.env.MARKET_DATA_WATCHLIST;
    delete process.env.MARKET_DATA_STALE_SECONDS;
    feed.open.mockImplementation(
      async (
        _instruments: string[],
        callback: (event: StreamEvent) => void,
      ) => {
        feedEvent = callback;
        return stop;
      },
    );
    store.ensureReady.mockResolvedValue(undefined);
    store.save.mockResolvedValue(undefined);
    store.close.mockResolvedValue(undefined);
    const module = await Test.createTestingModule({
      providers: [
        MarketDataCollector,
        { provide: KiteStreamService, useValue: feed },
        { provide: MarketTickStore, useValue: store },
      ],
    }).compile();
    collector = module.get(MarketDataCollector);
  });

  afterEach(async () => {
    await collector.onApplicationShutdown();
    jest.useRealTimers();
  });

  afterAll(() => {
    if (originalWatchlist === undefined)
      delete process.env.MARKET_DATA_WATCHLIST;
    else process.env.MARKET_DATA_WATCHLIST = originalWatchlist;
    if (originalThreshold === undefined)
      delete process.env.MARKET_DATA_STALE_SECONDS;
    else process.env.MARKET_DATA_STALE_SECONDS = originalThreshold;
  });

  function tick(): Extract<StreamEvent, { type: 'tick' }> {
    return {
      type: 'tick',
      instrument: 'NSE:TCS',
      instrumentToken: 123,
      lastPrice: 100,
      receivedAt: new Date().toISOString(),
      exchangeTimestamp: new Date().toISOString(),
      tradable: true,
      mode: 'full',
      quote: null,
      lastTradeTimestamp: null,
      openInterest: null,
      depth: null,
    };
  }

  it('continues saving ticks when a viewer disconnects', async () => {
    process.env.MARKET_DATA_WATCHLIST = 'NSE:TCS,NSE:SBIN';
    await collector.start();
    expect(feed.open).toHaveBeenCalledWith(
      ['NSE:TCS', 'NSE:SBIN'],
      expect.any(Function),
      expect.any(Function),
    );

    const listener = jest.fn();
    const unsubscribe = collector.subscribe(listener);
    unsubscribe();
    feedEvent(tick());
    await collector.stop();
    expect(store.save).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(listener).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'tick' }),
    );
  });

  it('warns when the persisted exchange timestamp or tick becomes stale', async () => {
    await collector.start();
    feedEvent({ type: 'status', status: 'connected' });
    let resolveTick: () => void = () => undefined;
    const persisted = new Promise<void>((resolve) => {
      resolveTick = resolve;
    });
    const events: CollectorEvent[] = [];
    collector.subscribe((event) => {
      events.push(event);
      if (event.type === 'tick') resolveTick();
    });
    feedEvent(tick());
    await persisted;
    expect(events).toContainEqual({
      type: 'freshness',
      instrument: 'NSE:TCS',
      state: 'fresh',
    });
    jest.advanceTimersByTime(60_000);
    expect(events).toContainEqual({
      type: 'freshness',
      instrument: 'NSE:TCS',
      state: 'stale',
    });
  });

  it('requires fresh ticks after a disconnect before reporting recovery', async () => {
    await collector.start();
    feedEvent({ type: 'status', status: 'connected' });
    feedEvent(tick());
    await jest.advanceTimersByTimeAsync(0);
    expect(collector.getStatus().live).toBe(true);

    feedEvent({ type: 'status', status: 'disconnected' });
    expect(collector.getStatus()).toMatchObject({
      live: false,
      freshness: { 'NSE:TCS': 'unknown' },
      lastGap: { detectedAt: expect.any(String), recoveredAt: null },
    });
    feedEvent({ type: 'status', status: 'connected' });
    expect(collector.getStatus().live).toBe(false);
    feedEvent(tick());
    await jest.advanceTimersByTimeAsync(0);
    expect(collector.getStatus()).toMatchObject({
      live: true,
      lastGap: { recoveredAt: expect.any(String) },
    });
  });

  it('does not use a pre-disconnect tick awaiting storage to prove recovery', async () => {
    let finishSave: () => void = () => undefined;
    store.save.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishSave = resolve;
      }),
    );
    await collector.start();
    feedEvent({ type: 'status', status: 'connected' });
    feedEvent(tick());
    await Promise.resolve();
    feedEvent({ type: 'status', status: 'disconnected' });
    feedEvent({ type: 'status', status: 'connected' });
    finishSave();
    await jest.advanceTimersByTimeAsync(0);
    expect(collector.getStatus().live).toBe(false);
    expect(collector.getStatus().lastGap?.recoveredAt).toBeNull();
  });

  it('stops collection and reports failed persistence', async () => {
    await collector.start();
    store.save.mockRejectedValueOnce(new Error('database unavailable'));
    let resolveFailure: () => void = () => undefined;
    const failed = new Promise<void>((resolve) => {
      resolveFailure = resolve;
    });
    collector.subscribe((event) => {
      if (event.type === 'status' && event.status === 'storage_failed')
        resolveFailure();
    });
    feedEvent(tick());
    await failed;
    expect(stop).toHaveBeenCalledTimes(1);
    expect(collector.getStatus().status).toBe('storage_failed');
  });

  it('reports database startup failure without opening the feed', async () => {
    store.ensureReady.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(collector.start()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(feed.open).not.toHaveBeenCalled();
    expect(collector.getStatus().status).toBe('start_failed');
  });

  it('resubscribes the feed to a new instrument list, and skips an unchanged one', async () => {
    await collector.start();
    expect(feed.open).toHaveBeenLastCalledWith(
      ['NSE:TCS'],
      expect.any(Function),
      expect.any(Function),
    );

    await collector.resubscribe(['NSE:INFY', 'NSE:NIFTY 50']);
    expect(stop).toHaveBeenCalled();
    expect(feed.open).toHaveBeenLastCalledWith(
      ['NSE:INFY', 'NSE:NIFTY 50'],
      expect.any(Function),
      expect.any(Function),
    );
    expect(collector.getStatus().watchlist).toEqual([
      'NSE:INFY',
      'NSE:NIFTY 50',
    ]);

    const opens = feed.open.mock.calls.length;
    await collector.resubscribe(['NSE:NIFTY 50', 'NSE:INFY']);
    expect(feed.open.mock.calls.length).toBe(opens);

    await expect(collector.resubscribe([])).rejects.toThrow(
      'No instruments to stream',
    );
  });
});
