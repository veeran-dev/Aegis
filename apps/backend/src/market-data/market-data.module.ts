import { Module } from '@nestjs/common';
import { KiteAuthService } from './kite-auth/kite-auth.service';
import { KiteAuthController } from './kite-auth/kite-auth.controller';
import { MarketDataController } from './market-data.controller';
import { MarketDataService } from './market-data.service';
import { KiteStreamService } from './kite-stream.service';
import { MarketDataCollector } from './market-data-collector.service';
import { MarketTickStore } from './market-tick.store';
import { CandleService } from './candle.service';

@Module({
  providers: [
    KiteAuthService,
    MarketDataService,
    KiteStreamService,
    MarketDataCollector,
    MarketTickStore,
    CandleService,
  ],
  controllers: [KiteAuthController, MarketDataController],
})
export class MarketDataModule {}
