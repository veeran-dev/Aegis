import { Controller, Get, Header } from '@nestjs/common';
import { MarketDataCollector } from '../market-data/market-data-collector.service';
import { TradingRuntime, type TradingHealth } from './trading.runtime';

@Controller('health')
export class HealthController {
  constructor(
    private readonly runtime: TradingRuntime,
    private readonly collector: MarketDataCollector,
  ) {}

  /** Paper trades of the daily picks, with their result so far. */
  @Get('pick-trades')
  @Header('Cache-Control', 'no-store')
  pickTrades() {
    return this.runtime.pickTrades();
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  health(): {
    trading: TradingHealth;
    feed: { status: string; live: boolean };
  } {
    const { status, live } = this.collector.getStatus();
    return { trading: this.runtime.health(), feed: { status, live } };
  }
}
