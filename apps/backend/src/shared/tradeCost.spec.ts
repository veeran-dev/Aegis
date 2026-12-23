import { costRates } from '../config/costs';
import { riskConfig } from '../config/risk';
import { computeCharges, ratesFor } from './charges';
import { costToRiskOf, minimumMove } from './tradeCost';

const RATES = ratesFor('2026-12-17');
const trade = {
  side: 'BUY' as const,
  entry: 1000,
  stopLoss: 995,
  t2: 1010,
  quantity: 50,
  riskPerShare: 5,
};

describe('costToRiskOf', () => {
  it('compares round-trip charges with the amount at risk', () => {
    const { total } = computeCharges(50_000, 50_500, RATES);
    const cost = costToRiskOf(trade, RATES);
    expect(cost).toMatchObject({ charges: total, risk: 250 });
    expect(cost?.ratio).toBeCloseTo(total / 250, 10);
  });

  it('uses the stop as the larger exit of a short', () => {
    const short = { ...trade, side: 'SELL' as const, stopLoss: 1005, t2: 990 };
    expect(costToRiskOf(short, RATES)?.charges).toBe(
      computeCharges(50_250, 50_000, RATES).total,
    );
  });

  it.each([
    ['no quantity', { quantity: 0 }],
    ['no risk', { riskPerShare: 0 }],
    ['bad price', { entry: NaN }],
  ])('is undefined with %s', (_name, change) => {
    expect(costToRiskOf({ ...trade, ...change }, RATES)).toBeUndefined();
  });
});

describe('minimumMove', () => {
  it('is the stop at which charges just reach the cost limit', () => {
    const { stopPct, targetPct } = minimumMove(RATES);
    expect(stopPct).toBeCloseTo(0.71, 2);
    expect(targetPct).toBeCloseTo(stopPct * riskConfig.minRewardRisk, 10);
  });

  it('is never below the minimum stop distance', () => {
    const free = { ...riskConfig, maxCostToRiskR: 1000 };
    expect(minimumMove(costRates[0], free).stopPct).toBeCloseTo(
      riskConfig.minStopDistancePct * 100,
      10,
    );
  });
});
