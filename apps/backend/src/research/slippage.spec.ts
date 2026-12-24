import { formatSlippage, quantile, roundTripPct } from './slippage';

const book = (bid: number, ask: number, quantity = 1_000) => ({
  buy: [{ price: bid, quantity }],
  sell: [{ price: ask, quantity }],
});

describe('roundTripPct', () => {
  it('is the spread when the best level is deep enough', () => {
    expect(roundTripPct(book(99.95, 100.05), 50_000)).toBeCloseTo(0.1, 5);
  });

  it('walks to worse prices when the best level is too small', () => {
    const thin = {
      buy: [{ price: 100, quantity: 1_000 }],
      sell: [
        { price: 100.1, quantity: 250 },
        { price: 100.5, quantity: 1_000 },
      ],
    };
    expect(roundTripPct(thin, 50_000)).toBeCloseTo(0.3, 2);
  });

  it.each([
    ['too little visible quantity', book(99, 100, 10)],
    ['an empty book', { buy: [], sell: [] }],
    ['zero prices after the close', book(0, 100)],
    ['a crossed book', book(100, 100)],
  ])('is undefined with %s', (_, value) => {
    expect(roundTripPct(value, 50_000)).toBeUndefined();
  });
});

it('reports the typical cost, the worst tenth and thin books per stock', () => {
  const samples = [
    ...[0.02, 0.02, 0.04].map((pct) => ({ symbol: 'AAA', pct })),
    { symbol: 'BBB', pct: 0.2 },
    { symbol: 'BBB', pct: undefined },
  ];
  const lines = formatSlippage(samples, 0.15).split('\n');

  expect(quantile([3, 1, 2], 0.5)).toBe(2);
  expect(lines[1]).toMatch(/BBB .*0\.200%.*too thin 50%/);
  expect(lines[2]).toMatch(/AAA .*typical 0\.020%.*worst tenth 0\.040%/);
});
