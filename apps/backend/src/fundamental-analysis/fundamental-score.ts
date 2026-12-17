import { DalalEnvelope, isObject, ScoreRule } from './fundamental.types';

function objectField(value: unknown, key: string): unknown {
  return isObject(value) ? value[key] : undefined;
}

function numberField(value: unknown, ...path: string[]): number | null {
  const result = path.reduce<unknown>(objectField, value);
  return typeof result === 'number' && Number.isFinite(result) ? result : null;
}

export function scoreFundamentals(
  financials: DalalEnvelope,
  shareholding: DalalEnvelope,
): {
  version: 'preliminary-1';
  value: number | null;
  unavailableReason: string | null;
  rules: ScoreRule[];
} {
  const periods = financials.data?.periods;
  const financialPeriod = Array.isArray(periods) ? periods[0] : undefined;
  const ownershipPeriods = shareholding.data?.periods;
  const ownershipPeriod = Array.isArray(ownershipPeriods)
    ? ownershipPeriods[0]
    : undefined;
  const pledged = numberField(ownershipPeriod, 'detail', 'pledged_pct');
  const inputs = [
    {
      name: 'annual_revenue_growth_positive',
      value: numberField(financials.data, 'growth', 'revenue', 'yoy'),
      test: (value: number) => value > 0,
    },
    {
      name: 'annual_profit_growth_positive',
      value: numberField(financials.data, 'growth', 'net_income', 'yoy'),
      test: (value: number) => value > 0,
    },
    {
      name: 'annual_net_margin_positive',
      value: numberField(financialPeriod, 'ratios', 'net_margin'),
      test: (value: number) => value > 0,
    },
    {
      name: 'promoter_pledge_zero',
      value:
        pledged !== null && pledged >= 0 && pledged <= 100 ? pledged : null,
      test: (value: number) => value === 0,
    },
  ];
  const rules = inputs.map(({ name, value, test }) => {
    const passed = value === null ? null : test(value);
    return {
      name,
      value,
      passed,
      points: passed === null ? null : passed ? 25 : 0,
    };
  });
  let unavailableReason: string | null = null;
  if (financials.stale || shareholding.stale) {
    unavailableReason = 'Source data is stale.';
  } else if (financials.data?.company_type !== 'general') {
    unavailableReason =
      'Scoring is available only for companies identified as general businesses.';
  } else if (
    financials.data.period_type !== 'annual' ||
    typeof objectField(financialPeriod, 'period_end') !== 'string' ||
    objectField(
      objectField(financials.data.growth, 'revenue'),
      'latest_period',
    ) !== objectField(financialPeriod, 'period_end') ||
    objectField(
      objectField(financials.data.growth, 'net_income'),
      'latest_period',
    ) !== objectField(financialPeriod, 'period_end')
  ) {
    unavailableReason = 'Annual growth and margin periods do not match.';
  } else if (rules.some((rule) => rule.passed === null)) {
    unavailableReason = 'One or more scoring inputs are unavailable.';
  }
  return {
    version: 'preliminary-1',
    value: unavailableReason
      ? null
      : rules.reduce((sum, rule) => sum + (rule.points ?? 0), 0),
    unavailableReason,
    rules,
  };
}
