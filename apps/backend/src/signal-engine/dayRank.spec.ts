import { snapshot5m } from '../../test/factories/signals';
import { rules } from '../config/rules';
import { rankStocks, volumeSoFar, type DayRankInput } from './dayRank';

const stock = (
  symbol: string,
  options: { ratio?: number; movePct?: number } = {},
): DayRankInput => ({
  symbol,
  window: [snapshot5m('09:45', { symbol, volRatioTod: options.ratio })],
  atrDaily: options.movePct ?? 2,
  previousClose: 100,
});

const order = (stocks: DayRankInput[], config = rules) =>
  rankStocks(stocks, config).map((r) => r.symbol);

describe('volumeSoFar', () => {
  it('divides the volume so far by the usual volume of the same candles', () => {
    const window = [
      snapshot5m('09:20', { volume: 300, volRatioTod: 3 }),
      snapshot5m('09:25', { volume: 100, volRatioTod: 0.5 }),
    ];
    // 400 traded, 100 + 200 usual.
    expect(volumeSoFar(window)).toBeCloseTo(400 / 300, 9);
  });

  it.each([undefined, Number.NaN, 0])(
    'is unknown without a baseline (%s)',
    (volRatioTod) =>
      expect(volumeSoFar([snapshot5m('09:20', { volRatioTod })])).toBe(
        undefined,
      ),
  );
});

describe('rankStocks', () => {
  it('puts higher volume first among stocks with the same daily move', () => {
    expect(order([stock('A', { ratio: 1 }), stock('B', { ratio: 3 })])).toEqual(
      ['B', 'A'],
    );
  });

  it('lets a steady stock with a good daily move beat a busy one that hardly moves', () => {
    const ranked = order([
      stock('BUSY', { ratio: 4, movePct: 1 }),
      stock('STEADY', { ratio: 1, movePct: 4 }),
      stock('QUIET1', { ratio: 1, movePct: 2 }),
      stock('BUSY2', { ratio: 5, movePct: 1.5 }),
    ]);
    expect(ranked.indexOf('STEADY')).toBeLessThan(ranked.indexOf('BUSY'));
  });

  it('never marks a stock down for low or unknown volume', () => {
    const scores = rankStocks([
      stock('LOW', { ratio: 0.3 }),
      stock('NORMAL', { ratio: 1 }),
      stock('UNKNOWN'),
    ]).map((r) => r.score);
    expect(new Set(scores).size).toBe(1);
  });

  it('breaks ties by symbol and does not depend on the input order', () => {
    const stocks = [stock('C'), stock('A'), stock('B')];
    expect(order(stocks)).toEqual(['A', 'B', 'C']);
    expect(order([...stocks].reverse())).toEqual(['A', 'B', 'C']);
  });

  it('uses the configured weights', () => {
    const config = {
      ...rules,
      dayRank: { ...rules.dayRank, volumeWeight: 0, dailyMoveWeight: 1 },
    };
    expect(
      order(
        [
          stock('BUSY', { ratio: 9, movePct: 1 }),
          stock('MOVER', { ratio: 1, movePct: 3 }),
        ],
        config,
      ),
    ).toEqual(['MOVER', 'BUSY']);
  });

  it('handles no stocks and one stock', () => {
    expect(rankStocks([])).toEqual([]);
    expect(order([stock('A')])).toEqual(['A']);
  });
});
