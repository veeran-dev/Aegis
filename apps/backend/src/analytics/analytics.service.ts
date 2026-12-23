import {
  BadRequestException,
  Injectable,
  OnApplicationShutdown,
} from '@nestjs/common';
import { Pool } from 'pg';
import { riskConfig } from '../config/risk';
import { loadTradingEnv } from '../config/env';
import type { TradingMode } from '../types/core';
import { AnalyticsEtl } from './etl';
import {
  breakdown,
  dailySharpe,
  equityCurve,
  maxDrawdown,
  summarize,
} from './metrics';
import { BreakdownQuery, EtlQuery, FilterQuery, TimelineQuery } from './query';
import { buildTimeline, type StockTimeline } from './timeline';
import { TimelineRepository } from './timelineRepository';
import { FactRepository } from './repository';

const parse = <T>(
  schema: {
    safeParse(input: unknown): { success: true; data: T } | { success: false };
  },
  input: unknown,
): T => {
  const result = schema.safeParse(input);
  if (!result.success)
    throw new BadRequestException('Invalid query parameters.');
  return result.data;
};

/** Read-only analytics over stored trade facts, plus the ETL entry point. */
@Injectable()
export class AnalyticsService implements OnApplicationShutdown {
  private pool?: Pool;

  private db(): Pool {
    this.pool ??= new Pool({ connectionString: loadTradingEnv().databaseUrl });
    return this.pool;
  }

  async summary(query: unknown) {
    const trades = await new FactRepository(this.db()).facts(
      parse(FilterQuery, query),
    );
    const curve = equityCurve(trades, riskConfig.capital);
    return {
      summary: summarize(trades),
      maxDrawdown: maxDrawdown(curve),
      dailySharpe: dailySharpe(curve),
      profitableDaysPct: curve.length
        ? (curve.filter((day) => day.netPnl > 0).length / curve.length) * 100
        : 0,
      startingCapital: riskConfig.capital,
    };
  }

  async equity(query: unknown) {
    const trades = await new FactRepository(this.db()).facts(
      parse(FilterQuery, query),
    );
    return equityCurve(trades, riskConfig.capital);
  }

  async breakdown(query: unknown) {
    const { by, ...filter } = parse(BreakdownQuery, query);
    return breakdown(await new FactRepository(this.db()).facts(filter), by);
  }

  /** One stock's day: picks, checks, signals, risk, fills, exits, news. */
  async timeline(query: unknown): Promise<StockTimeline> {
    const { mode, symbol, date } = parse(TimelineQuery, query);
    return buildTimeline(
      await new TimelineRepository(this.db()).load(mode, symbol, date),
    );
  }

  trades(query: unknown) {
    return new FactRepository(this.db()).facts(parse(FilterQuery, query));
  }

  async runEtl(query: unknown): Promise<{ date: string; trades: number }> {
    const { date, mode } = parse(EtlQuery, query);
    return { date, trades: await this.runDay(date, mode) };
  }

  runDay(date: string, mode: TradingMode): Promise<number> {
    return new AnalyticsEtl(this.db()).runDay(date, mode);
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool?.end();
  }
}
