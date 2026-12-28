/**
 * Tests use a fixed capital, so the owner can change `capital` in
 * `src/config/risk.ts` without breaking the worked examples in the specs.
 * Every other risk limit still comes from the real file.
 */
jest.mock('../src/config/risk', () => {
  const actual = jest.requireActual('../src/config/risk');
  return {
    ...actual,
    riskConfig: Object.freeze({ ...actual.riskConfig, capital: 200_000 }),
  };
});
