import { levels } from '../../test/factories/signals';
import { rules, type RulesConfig } from '../config/rules';
import { rankText } from '../shared/planText';
import type { PastBreaks } from '../types/levels';
import { planStock } from './morningPlan';
import { rankPlans, type RankInput } from './planRank';

const config = (
  planRank: Partial<RulesConfig['planRank']> = {},
  maxTrades = 3,
): RulesConfig => ({
  ...rules,
  morningPlan: { ...rules.morningPlan, maxTrades },
  planRank: { ...rules.planRank, enabled: true, ...planRank },
});
/** A stock whose usual daily move is `atrPct` percent; the target is half. */
const stock = (
  name: string,
  atrPct: number,
  scannerPlace: number,
  pastBreaks?: PastBreaks,
  price = 500,
): RankInput => {
  const snapshot = levels({
    symbol: `NSE:${name}`,
    pdh: price * 1.01,
    pdl: price * 0.98,
    pdc: price,
    atrDaily: (price * atrPct) / 100,
    ...(pastBreaks ? { pastBreaks } : {}),
  });
  return {
    plan: planStock(snapshot, undefined, 0.05),
    levels: snapshot,
    scannerPlace,
  };
};
const table = (list: RankInput[], cfg: RulesConfig = config()) =>
  rankPlans(list, cfg).map((p) => [p.symbol, p.rank?.verdict]);

describe('rankPlans', () => {
  const list = [
    stock('A', 3, 0),
    stock('B', 5, 1),
    stock('C', 1, 2), // too quiet: no plan
    stock('D', 4, 3),
    stock('E', 3.5, 4),
  ];

  it('is off by default', () => {
    expect(rules.planRank.enabled).toBe(false);
  });

  it('picks the biggest planned profits, keeps the rest in reserve', () => {
    expect(table(list)).toEqual([
      ['NSE:B', 'PICK'],
      ['NSE:D', 'PICK'],
      ['NSE:E', 'PICK'],
      ['NSE:A', 'RESERVE'],
      ['NSE:C', undefined],
    ]);
  });

  it('works out quantity and profit after costs for an equal share', () => {
    const [best] = rankPlans(list, config());
    // Rs 33,333 at 500 = 66 shares; 66 x 12.5 = 825 before costs of about 86.
    expect(best.rank).toMatchObject({ place: 1, quantity: 66, price: 500 });
    expect(best.rank?.movePct).toBeCloseTo(2.5);
    expect(best.rank?.profit).toBeGreaterThan(730);
    expect(best.rank?.profit).toBeLessThan(745);
    // Two thirds of the Rs 50,000 that risk.ts allows.
    expect(best.rank?.sizeMultiplier).toBeCloseTo(2 / 3);
    expect(rankText(best)).toMatch(
      /^1\. PICK: price 500, BUY target .* 66 shares, profit ₹7\d\d$/,
    );
  });

  it('never plans more than risk.ts allows for one order', () => {
    const [best] = rankPlans(list, config({ budget: 1_000_000 }));
    expect(best.rank).toMatchObject({ quantity: 100, sizeMultiplier: 1 });
  });

  it('rejects a profit under the minimum, not one exactly on it', () => {
    const profit = rankPlans([list[0]], config())[0].rank?.profit ?? 0;
    expect(table([list[0]], config({ minProfit: profit }))).toEqual([
      ['NSE:A', 'PICK'],
    ]);
    const [out] = rankPlans([list[0]], config({ minProfit: profit + 0.01 }));
    expect(out.rank).toMatchObject({ verdict: 'REJECTED' });
    expect(rankText(out)).toContain('planned profit is under');
  });

  it('rejects a stock whose single share is over the budget', () => {
    const [out] = rankPlans([stock('X', 4, 0, undefined, 40_000)], config());
    expect(out.rank).toMatchObject({ verdict: 'REJECTED', quantity: 0 });
    expect(out.rank?.reason).toContain('one share costs more than');
  });

  it("keeps the scanner's order when asked, and for equal stocks", () => {
    const symbols = (cfg: RulesConfig) => table(list, cfg).map(([s]) => s);
    expect(symbols(config({ by: 'SCANNER' })).slice(0, 4)).toEqual([
      'NSE:A',
      'NSE:B',
      'NSE:D',
      'NSE:E',
    ]);
    expect(table([stock('Q', 4, 1), stock('P', 4, 0)])[0][0]).toBe('NSE:P');
  });

  it('ranks by past breaks, cautious when there are few', () => {
    const past = (breaks: number, meanPct: number): PastBreaks => ({
      breaks,
      targets: 0,
      meanPct,
    });
    const cfg = config({ by: 'EXPECTED' }, 1);
    const ranked = rankPlans(
      [
        stock('FAR', 5, 0, past(60, -0.2)),
        stock('LUCKY', 3, 1, past(1, 1)),
        stock('STEADY', 3, 2, past(60, 0.4)),
        stock('NEW', 3, 3),
      ],
      cfg,
    );
    expect(ranked.map((p) => p.symbol)).toEqual([
      'NSE:STEADY',
      'NSE:LUCKY',
      'NSE:NEW',
      'NSE:FAR',
    ]);
    expect(rankText(ranked[0])).toContain('from 60 past breaks');
  });
});
