import { Module } from '@nestjs/common';
import { MarketDataModule } from '../market-data/market-data.module';
import { HealthController } from './health.controller';
import { TradingRuntime } from './trading.runtime';

@Module({
  imports: [MarketDataModule],
  providers: [TradingRuntime],
  controllers: [HealthController],
})
export class TradingModule {}
