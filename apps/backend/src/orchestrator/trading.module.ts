import { Module } from '@nestjs/common';
import { AnalyticsModule } from '../analytics/analytics.module';
import { MarketDataModule } from '../market-data/market-data.module';
import { HealthController } from './health.controller';
import { TradingRuntime } from './trading.runtime';

@Module({
  imports: [MarketDataModule, AnalyticsModule],
  providers: [TradingRuntime],
  controllers: [HealthController],
})
export class TradingModule {}
