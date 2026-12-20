import { nseTickSizeForPrice } from './tickSize';

describe('nseTickSizeForPrice', () => {
  it.each([
    [249.99, 0.01],
    [250, 0.05],
    [1000, 0.05],
    [1000.05, 0.1],
    [5000, 0.1],
    [5000.5, 0.5],
    [10000, 0.5],
    [10000.01, 1],
    [20000, 1],
    [20001, 5],
  ])('maps %s to %s', (price, expected) => {
    expect(nseTickSizeForPrice(price)).toBe(expected);
  });

  it.each([0, -1, NaN, Infinity])('rejects invalid price %s', (price) => {
    expect(() => nseTickSizeForPrice(price)).toThrow(RangeError);
  });
});
