export type JsonObject = Record<string, unknown>;

export interface DalalEnvelope {
  status: 'success';
  data: JsonObject | null;
  source: string | null;
  as_of: string | null;
  cached_at: string | null;
  stale: boolean;
  reason_code: string | null;
  freshness: unknown;
  meta: unknown;
  exchange_prices: string | null;
}

export interface ScoreRule {
  name: string;
  value: number | null;
  passed: boolean | null;
  points: number | null;
}

export interface FundamentalReport {
  identifier: string;
  generatedAt: string;
  expiresAt: string;
  score: {
    version: 'preliminary-1';
    value: number | null;
    unavailableReason: string | null;
    rules: ScoreRule[];
  };
  sources: {
    financials: DalalEnvelope;
    companyReport: DalalEnvelope;
    shareholding: DalalEnvelope;
  };
}

export function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
