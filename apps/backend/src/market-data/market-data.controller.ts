import {
  BadRequestException,
  Controller,
  Get,
  Header,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { MarketDataCollector } from './market-data-collector.service';
import { MarketDataService } from './market-data.service';
import { CandleService } from './candle.service';

@Controller('market-data')
export class MarketDataController {
  constructor(
    private readonly marketData: MarketDataService,
    private readonly collector: MarketDataCollector,
    private readonly candles: CandleService,
  ) {}

  @Get('ltp')
  @Header('Cache-Control', 'no-store')
  lastPrice(@Query('instrument') instrument: unknown) {
    return this.marketData.lastPrice(instrument);
  }

  @Get('status')
  @Header('Cache-Control', 'no-store')
  status() {
    return this.collector.getStatus();
  }

  @Get('candles')
  @Header('Cache-Control', 'no-store')
  getCandles(
    @Query('instrument') instrument: unknown,
    @Query('timeframe') timeframe: unknown,
  ) {
    return this.candles.today(instrument, timeframe);
  }

  @Get('reference-candles')
  @Header('Cache-Control', 'no-store')
  getReferenceCandles(
    @Query('instrument') instrument: unknown,
    @Query('timeframe') timeframe: unknown,
  ) {
    return this.marketData.referenceCandles(instrument, timeframe);
  }

  @Get('stream')
  async streamPrices(
    @Query('instrument') instrument: unknown,
    @Res() response: Response,
  ): Promise<void> {
    if (instrument !== undefined && typeof instrument !== 'string') {
      throw new BadRequestException('Invalid instrument');
    }
    if (
      typeof instrument === 'string' &&
      !this.collector.getStatus().watchlist.includes(instrument)
    ) {
      throw new BadRequestException(
        'Instrument is not in the active watchlist',
      );
    }
    response.setHeader('Content-Type', 'text/event-stream');
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Accel-Buffering', 'no');
    const unsubscribe = this.collector.subscribe((event) => {
      if (
        event.type !== 'status' &&
        instrument &&
        event.instrument !== instrument
      )
        return;
      if (response.destroyed) return;
      if (!response.write(`data: ${JSON.stringify(event)}\n\n`))
        response.destroy();
    });
    response.on('close', unsubscribe);
    if (response.destroyed) unsubscribe();
  }
}
