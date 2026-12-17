import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { MarketDataCollector } from './market-data-collector.service';
import { CandleRow, MarketTickStore } from './market-tick.store';

export type Candle = {
  start: string;
  end: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  volumeComplete: boolean;
  tickCount: number;
  closed: boolean;
};

const FIVE_MINUTES = 5 * 60_000;
const FIFTEEN_MINUTES = 3 * FIVE_MINUTES;
const CLOSE_GRACE_MS = 1500;

@Injectable()
export class CandleService {
  private readonly logger = new Logger(CandleService.name);

  constructor(
    private readonly store: MarketTickStore,
    private readonly collector: MarketDataCollector,
  ) {}

  async today(instrument: unknown, timeframe: unknown): Promise<Candle[]> {
    if (
      typeof instrument !== 'string' ||
      !this.collector.getStatus().watchlist.includes(instrument)
    ) {
      throw new BadRequestException(
        'Instrument is not in the active watchlist',
      );
    }
    if (timeframe !== '5m' && timeframe !== '15m') {
      throw new BadRequestException('Timeframe must be 5m or 15m');
    }

    try {
      const rows = await this.store.candlesForToday(instrument);
      const now = Date.now();
      const candles = rows.map((row) => this.toCandle(row, now));
      return timeframe === '5m' ? candles : this.aggregate(candles, now);
    } catch (error) {
      this.logger.error('Failed to build candles from stored market ticks');
      throw new ServiceUnavailableException(
        'Candle data is unavailable. Check backend logs and database.',
      );
    }
  }

  private toCandle(row: CandleRow, now: number): Candle {
    const start = row.start.getTime();
    const values = [row.open, row.high, row.low, row.close].map(Number);
    const volume = Number(row.volume);
    const tickCount = Number(row.tick_count);
    if (
      !Number.isFinite(start) ||
      values.some((value) => !Number.isFinite(value) || value < 0) ||
      !Number.isSafeInteger(volume) ||
      volume < 0 ||
      !Number.isSafeInteger(tickCount) ||
      tickCount < 1
    ) {
      throw new Error('Invalid candle data');
    }
    return {
      start: new Date(start).toISOString(),
      end: new Date(start + FIVE_MINUTES).toISOString(),
      open: values[0],
      high: values[1],
      low: values[2],
      close: values[3],
      volume,
      volumeComplete: row.volume_complete,
      tickCount,
      closed: now >= start + FIVE_MINUTES + CLOSE_GRACE_MS,
    };
  }

  private aggregate(candles: Candle[], now: number): Candle[] {
    const groups = new Map<number, Candle[]>();
    for (const candle of candles) {
      const start = Date.parse(candle.start);
      const bucket = Math.floor(start / FIFTEEN_MINUTES) * FIFTEEN_MINUTES;
      const group = groups.get(bucket) ?? [];
      group.push(candle);
      groups.set(bucket, group);
    }
    return [...groups.entries()].map(([start, group]) => ({
      start: new Date(start).toISOString(),
      end: new Date(start + FIFTEEN_MINUTES).toISOString(),
      open: group[0].open,
      high: Math.max(...group.map((candle) => candle.high)),
      low: Math.min(...group.map((candle) => candle.low)),
      close: group[group.length - 1].close,
      volume: group.reduce((sum, candle) => sum + candle.volume, 0),
      volumeComplete:
        group.length === 3 && group.every((candle) => candle.volumeComplete),
      tickCount: group.reduce((sum, candle) => sum + candle.tickCount, 0),
      closed: now >= start + FIFTEEN_MINUTES + CLOSE_GRACE_MS,
    }));
  }
}
