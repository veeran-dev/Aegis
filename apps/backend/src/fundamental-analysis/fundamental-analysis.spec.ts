import { BadRequestException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DalalosClient } from './dalalos.client';
import { FundamentalAnalysisService } from './fundamental-analysis.service';
import { FundamentalReportStore } from './fundamental-report.store';
import { scoreFundamentals } from './fundamental-score';
import { DalalEnvelope } from './fundamental.types';

function envelope(data: Record<string, unknown> | null): DalalEnvelope {
  return {
    status: 'success',
    data,
    source: 'test',
    as_of: '2026-03-31',
    cached_at: '2026-04-10T00:00:00Z',
    stale: false,
    reason_code: null,
    freshness: null,
    meta: null,
    exchange_prices: null,
  };
}

function financials(): DalalEnvelope {
  return envelope({
    company_type: 'general',
    period_type: 'annual',
    periods: [{ period_end: '2026-03-31', ratios: { net_margin: 0.1 } }],
    growth: {
      revenue: { yoy: 0.1, latest_period: '2026-03-31' },
      net_income: { yoy: -0.1, latest_period: '2026-03-31' },
    },
  });
}

function shareholding(): DalalEnvelope {
  return envelope({ periods: [{ detail: { pledged_pct: 0 } }] });
}

describe('preliminary fundamental score', () => {
  it('scores the approved rules and reports their values', () => {
    const score = scoreFundamentals(financials(), shareholding());
    expect(score.value).toBe(75);
    expect(score.rules.map((rule) => rule.passed)).toEqual([
      true,
      false,
      true,
      true,
    ]);
  });

  it('does not score missing or invalid pledge data', () => {
    for (const pledge of [null, -1, 101]) {
      const score = scoreFundamentals(
        financials(),
        envelope({ periods: [{ detail: { pledged_pct: pledge } }] }),
      );
      expect(score.value).toBeNull();
      expect(score.rules[3].passed).toBeNull();
    }
  });

  it('does not score stale, mismatched-period, or non-general data', () => {
    expect(
      scoreFundamentals({ ...financials(), stale: true }, shareholding()).value,
    ).toBeNull();
    const differentPeriod = financials();
    differentPeriod.data = {
      ...differentPeriod.data,
      periods: [{ period_end: '2025-03-31', ratios: { net_margin: 0.1 } }],
    };
    expect(scoreFundamentals(differentPeriod, shareholding()).value).toBeNull();
    const bank = financials();
    bank.data = { ...bank.data, company_type: 'bank' };
    expect(scoreFundamentals(bank, shareholding()).value).toBeNull();
  });
});

describe('FundamentalAnalysisService', () => {
  const provider = {
    rest: jest.fn(),
    shareholding: jest.fn(),
  };
  const store = { findFresh: jest.fn(), save: jest.fn() };
  let service: FundamentalAnalysisService;

  beforeEach(async () => {
    jest.clearAllMocks();
    provider.rest.mockImplementation((_identifier: string, route: string) =>
      Promise.resolve(route === 'financials' ? financials() : envelope({})),
    );
    provider.shareholding.mockResolvedValue(shareholding());
    store.findFresh.mockResolvedValue(null);
    store.save.mockResolvedValue(undefined);
    const module = await Test.createTestingModule({
      providers: [
        FundamentalAnalysisService,
        { provide: DalalosClient, useValue: provider },
        { provide: FundamentalReportStore, useValue: store },
      ],
    }).compile();
    service = module.get(FundamentalAnalysisService);
  });

  it('fetches and stores a report with a 24-hour expiry', async () => {
    const report = await service.report(' tcs ');
    expect(report.identifier).toBe('TCS');
    expect(Date.parse(report.expiresAt) - Date.parse(report.generatedAt)).toBe(
      24 * 60 * 60 * 1000,
    );
    expect(report.score.value).toBe(75);
    expect(provider.rest).toHaveBeenCalledTimes(2);
    expect(provider.shareholding).toHaveBeenCalledWith('TCS');
    expect(store.save).toHaveBeenCalledWith(report);
  });

  it('uses a fresh persisted report without contacting DalalOS', async () => {
    const report = await service.report('TCS');
    jest.clearAllMocks();
    store.findFresh.mockResolvedValue(report);
    expect(await service.report('tcs')).toEqual(report);
    expect(provider.rest).not.toHaveBeenCalled();
    expect(provider.shareholding).not.toHaveBeenCalled();
  });

  it('coalesces concurrent refreshes and surfaces failures without saving', async () => {
    provider.shareholding.mockRejectedValue(new Error('provider unavailable'));
    const results = await Promise.allSettled([
      service.report('TCS'),
      service.report('TCS'),
    ]);
    expect(results.map((result) => result.status)).toEqual([
      'rejected',
      'rejected',
    ]);
    expect(provider.shareholding).toHaveBeenCalledTimes(1);
    expect(store.save).not.toHaveBeenCalled();
  });

  it('rejects invalid identifiers before contacting the store', async () => {
    await expect(service.report('../TCS')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(store.findFresh).not.toHaveBeenCalled();
  });
});
