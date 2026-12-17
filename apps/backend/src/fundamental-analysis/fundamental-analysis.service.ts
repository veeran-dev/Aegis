import { BadRequestException, Injectable } from '@nestjs/common';
import { DalalosClient } from './dalalos.client';
import { FundamentalReportStore } from './fundamental-report.store';
import { scoreFundamentals } from './fundamental-score';
import { FundamentalReport } from './fundamental.types';

const REPORT_TTL_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class FundamentalAnalysisService {
  private readonly inFlight = new Map<string, Promise<FundamentalReport>>();

  constructor(
    private readonly provider: DalalosClient,
    private readonly store: FundamentalReportStore,
  ) {}

  async report(input: unknown): Promise<FundamentalReport> {
    if (typeof input !== 'string') {
      throw new BadRequestException('Provide a symbol, ISIN, or BSE code.');
    }
    const identifier = input.trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9&._-]{0,31}$/.test(identifier)) {
      throw new BadRequestException('Invalid symbol, ISIN, or BSE code.');
    }
    const cached = await this.store.findFresh(identifier);
    if (cached) return cached;

    const existing = this.inFlight.get(identifier);
    if (existing) return existing;
    const pending = this.refresh(identifier);
    this.inFlight.set(identifier, pending);
    try {
      return await pending;
    } finally {
      this.inFlight.delete(identifier);
    }
  }

  private async refresh(identifier: string): Promise<FundamentalReport> {
    const [financials, companyReport, shareholding] = await Promise.all([
      this.provider.rest(identifier, 'financials'),
      this.provider.rest(identifier, 'report'),
      this.provider.shareholding(identifier),
    ]);
    const generatedAt = new Date();
    const report: FundamentalReport = {
      identifier,
      generatedAt: generatedAt.toISOString(),
      expiresAt: new Date(generatedAt.getTime() + REPORT_TTL_MS).toISOString(),
      score: scoreFundamentals(financials, shareholding),
      sources: { financials, companyReport, shareholding },
    };
    await this.store.save(report);
    return report;
  }
}
