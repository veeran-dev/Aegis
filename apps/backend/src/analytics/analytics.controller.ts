import { Controller, Get, Header, Post, Query } from '@nestjs/common';
import { AnalyticsService } from './analytics.service';

@Controller('api/analytics')
export class AnalyticsController {
  constructor(private readonly analytics: AnalyticsService) {}

  @Get('summary')
  @Header('Cache-Control', 'no-store')
  summary(@Query() query: unknown) {
    return this.analytics.summary(query);
  }

  @Get('equity')
  @Header('Cache-Control', 'no-store')
  equity(@Query() query: unknown) {
    return this.analytics.equity(query);
  }

  @Get('breakdown')
  @Header('Cache-Control', 'no-store')
  breakdown(@Query() query: unknown) {
    return this.analytics.breakdown(query);
  }

  @Get('trades')
  @Header('Cache-Control', 'no-store')
  trades(@Query() query: unknown) {
    return this.analytics.trades(query);
  }

  /** One stock's decision timeline: ?symbol=NSE:TCS&date=YYYY-MM-DD[&mode=paper]. */
  @Get('timeline')
  @Header('Cache-Control', 'no-store')
  timeline(@Query() query: unknown) {
    return this.analytics.timeline(query);
  }

  /** Rebuilds one day's trade facts (also runs automatically after the close). */
  @Post('etl')
  @Header('Cache-Control', 'no-store')
  etl(@Query() query: unknown) {
    return this.analytics.runEtl(query);
  }
}
