import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { CandleService } from './candle.service';
import { MarketDataCollector } from './market-data-collector.service';
import { CandleRow, MarketTickStore } from './market-tick.store';

describe('CandleService', () => {
  const candlesForToday = jest.fn();
  let service: CandleService;

  const row = (
    time: string,
    open: string,
    high: string,
    low: string,
    close: string,
    volume: string,
    complete = true,
  ): CandleRow => ({
    start: new Date(`2026-12-17T${time}:00Z`),
    open,
    high,
    low,
    close,
    volume,
    volume_complete: complete,
    tick_count: '2',
  });

  beforeEach(async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-17T04:02:00Z'));
    candlesForToday.mockReset();
    const module = await Test.createTestingModule({
      providers: [
        CandleService,
        { provide: MarketTickStore, useValue: { candlesForToday } },
        {
          provide: MarketDataCollector,
          useValue: { getStatus: () => ({ watchlist: ['NSE:TCS'] }) },
        },
      ],
    }).compile();
    service = module.get(CandleService);
  });

  afterEach(() => jest.useRealTimers());

  it('returns 5-minute candles with the correct close grace and volume quality', async () => {
    candlesForToday.mockResolvedValue([
      row('03:45', '100', '104', '99', '103', '10', false),
      row('04:00', '103', '105', '102', '104', '8'),
    ]);
    const result = await service.today('NSE:TCS', '5m');
    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({
      open: 100,
      high: 104,
      low: 99,
      close: 103,
      volume: 10,
      volumeComplete: false,
      closed: true,
    });
    expect(result[1].closed).toBe(false);
  });

  it('aggregates observed five-minute candles without inventing missing intervals', async () => {
    candlesForToday.mockResolvedValue([
      row('03:45', '100', '104', '99', '103', '10'),
      row('03:55', '103', '105', '101', '102', '5'),
      row('04:00', '102', '106', '100', '105', '7'),
    ]);
    const result = await service.today('NSE:TCS', '15m');
    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({
      start: '2026-12-17T03:45:00.000Z',
      end: '2026-12-17T04:00:00.000Z',
      open: 100,
      high: 105,
      low: 99,
      close: 102,
      volume: 15,
      volumeComplete: false,
      tickCount: 4,
      closed: true,
    });
    expect(result[1].closed).toBe(false);
  });

  it('rejects invalid requests and surfaces database failures', async () => {
    await expect(service.today('NSE:OTHER', '5m')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.today('NSE:TCS', '1m')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    candlesForToday.mockRejectedValue(new Error('database unavailable'));
    await expect(service.today('NSE:TCS', '5m')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});
