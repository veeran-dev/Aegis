import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { MarketDataModule } from './market-data/market-data.module';
import { AnalyticsModule } from './analytics/analytics.module';
import { TradingModule } from './orchestrator/trading.module';
import { FundamentalAnalysisModule } from './fundamental-analysis/fundamental-analysis.module';
import { PicksModule } from './picks/picks.controller';

@Module({
  imports: [
    MarketDataModule,
    FundamentalAnalysisModule,
    TradingModule,
    AnalyticsModule,
    PicksModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
