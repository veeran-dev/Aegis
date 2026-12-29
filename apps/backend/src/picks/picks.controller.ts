import {
  BadRequestException,
  Controller,
  Get,
  Header,
  Injectable,
  Module,
  NotFoundException,
  OnApplicationShutdown,
  Query,
} from '@nestjs/common';
import { Pool } from 'pg';
import { loadTradingEnv } from '../config/env';
import { recentTrades, tradeTotals } from '../pick-trades/pgStore';
import { loadDates, loadDay, loadScorecard } from './pgStore';

/** Read-only: lists are made by `npm run picks`. */
@Injectable()
export class PicksReader implements OnApplicationShutdown {
  private pool?: Pool;

  private db(): Pool {
    this.pool ??= new Pool({
      connectionString: loadTradingEnv().databaseUrl,
      max: 2,
    });
    return this.pool;
  }

  day(date?: string) {
    return loadDay(this.db(), date);
  }

  dates() {
    return loadDates(this.db());
  }

  scorecard() {
    return loadScorecard(this.db());
  }

  async trades() {
    const [trades, totals] = await Promise.all([
      recentTrades(this.db()),
      tradeTotals(this.db()),
    ]);
    return { trades, totals };
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool?.end();
  }
}

@Controller('api/picks')
export class PicksController {
  constructor(private readonly reader: PicksReader) {}

  /** ?date=YYYY-MM-DD, or the newest list. */
  @Get()
  @Header('Cache-Control', 'no-store')
  async day(@Query('date') date?: string) {
    if (
      date !== undefined &&
      (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)))
    ) {
      throw new BadRequestException('date must be YYYY-MM-DD');
    }
    const day = await this.reader.day(date);
    if (!day) throw new NotFoundException('No picks are saved');
    return day;
  }

  @Get('dates')
  @Header('Cache-Control', 'no-store')
  dates() {
    return this.reader.dates();
  }

  /** Paper trades of the chosen picks (PICKS_TRADING). */
  @Get('trades')
  @Header('Cache-Control', 'no-store')
  trades() {
    return this.reader.trades();
  }

  @Get('scorecard')
  @Header('Cache-Control', 'no-store')
  scorecard() {
    return this.reader.scorecard();
  }
}

@Module({ controllers: [PicksController], providers: [PicksReader] })
export class PicksModule {}
