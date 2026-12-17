import { Controller, Get, Header, Query, Redirect } from '@nestjs/common';
import { KiteAuthService } from './kite-auth.service';
import { MarketDataCollector } from '../market-data-collector.service';

@Controller('kite')
export class KiteAuthController {
  constructor(
    private readonly auth: KiteAuthService,
    private readonly collector: MarketDataCollector,
  ) {}

  @Get('login')
  @Header('Cache-Control', 'no-store')
  @Redirect()
  login(): { url: string } {
    return { url: this.auth.loginUrl() };
  }

  @Get('callback')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @Redirect('/kite/login-complete', 303)
  async callback(
    @Query('state') state: unknown,
    @Query('request_token') requestToken: unknown,
    @Query('status') status: unknown,
  ): Promise<void> {
    await this.auth.completeLogin(state, requestToken, status);
    await this.collector.start();
  }

  @Get('login-complete')
  @Header('Cache-Control', 'no-store')
  loginComplete(): string {
    return 'Kite login completed. You can close this tab.';
  }
}
