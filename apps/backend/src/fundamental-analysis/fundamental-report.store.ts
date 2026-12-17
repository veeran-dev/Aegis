import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { Pool } from 'pg';
import { FundamentalReport } from './fundamental.types';

@Injectable()
export class FundamentalReportStore implements OnApplicationShutdown {
  private readonly logger = new Logger(FundamentalReportStore.name);
  private pool?: Pool;

  private database(): Pool {
    if (!this.pool) {
      const connectionString = process.env.DATABASE_URL;
      if (!connectionString) throw new Error('DATABASE_URL is not configured');
      this.pool = new Pool({
        connectionString,
        max: 2,
        connectionTimeoutMillis: 10_000,
        query_timeout: 10_000,
      });
      this.pool.on('error', () =>
        this.logger.error('Fundamental report database connection failed'),
      );
    }
    return this.pool;
  }

  async findFresh(identifier: string): Promise<FundamentalReport | null> {
    const result = await this.database().query<{ report: FundamentalReport }>(
      `SELECT report FROM fundamental_reports
       WHERE identifier = $1 AND expires_at > NOW()`,
      [identifier],
    );
    return result.rows[0]?.report ?? null;
  }

  async save(report: FundamentalReport): Promise<void> {
    await this.database().query(
      `INSERT INTO fundamental_reports (identifier, generated_at, expires_at, report)
       VALUES ($1, $2, $3, $4::jsonb)
       ON CONFLICT (identifier) DO UPDATE SET
         generated_at = EXCLUDED.generated_at,
         expires_at = EXCLUDED.expires_at,
         report = EXCLUDED.report`,
      [
        report.identifier,
        report.generatedAt,
        report.expiresAt,
        JSON.stringify(report),
      ],
    );
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool?.end();
    this.pool = undefined;
  }
}
