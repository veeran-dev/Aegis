import { riskConfig } from '../config/risk';
import { riskAccount, riskMarket, riskSignal } from '../../test/factories/risk';
import type { Position } from '../types/order';
import type { AccountState } from '../types/risk';
import { capitalAvailable, totalOpenRisk } from './checks';
import { capitalLeft, lossIfAllStopsHit, riskToStop } from './portfolio';
import { positionSize } from './sizer';

const held = (overrides: Partial<Position> = {}): Position =>
  ({
    id: 'p1',
    signalId: 's1',
    symbol: 'NSE:SBIN',
    side: 'BUY',
    quantity: 50,
    entryPrice: 1_000,
    stopLoss: 990,
    ...overrides,
  } as Position);
const waiting = {
  signalId: 's2',
  symbol: 'NSE:LT',
  side: 'SELL' as const,
  quantity: 20,
  entry: 2_000,
  stopLoss: 2_020,
  expiresAt: new Date(0),
};
const signal = riskSignal({
  entry: 1_000,
  stopLoss: 990,
  riskPerShare: 10,
  sizeMultiplier: 1,
});
const check = (
  run: typeof totalOpenRisk,
  parts: Partial<AccountState>,
): boolean => {
  const account = riskAccount({ availableMargin: 1_000_000, ...parts });
  const size = positionSize(signal, account, riskConfig);
  return run({
    signal,
    account,
    market: riskMarket(),
    cfg: riskConfig,
    size,
  }).passed;
};

describe('riskToStop', () => {
  const base = { side: 'BUY' as const, quantity: 50, entry: 1_000 };
  it.each([
    ['a long', { ...base, stopLoss: 990 }, 500],
    ['a short', { ...base, side: 'SELL' as const, stopLoss: 1_010 }, 500],
    ['a stop past breakeven', { ...base, stopLoss: 1_002 }, 0],
    ['a missing long stop', { ...base, stopLoss: 0 }, 50_000],
    [
      'a missing short stop',
      { ...base, side: 'SELL' as const, stopLoss: 0 },
      50_000,
    ],
  ])('%s', (_, exposure, expected) => {
    expect(riskToStop(exposure)).toBe(expected);
  });
});

describe('capital left', () => {
  it('takes off open trades, waiting entries and losses, but adds no profit', () => {
    const holdings = { openPositions: [held()], pending: [waiting] };
    expect(capitalLeft(riskAccount(holdings))).toBe(110_000);
    expect(capitalLeft(riskAccount({ ...holdings, realizedPnl: -3_000 }))).toBe(
      107_000,
    );
    expect(capitalLeft(riskAccount({ ...holdings, realizedPnl: 3_000 }))).toBe(
      110_000,
    );
  });

  it('sizes the next trade from what is left, whatever the margin allows', () => {
    const account = riskAccount({
      availableMargin: 1_000_000,
      openPositions: [held({ quantity: 180 })],
    });
    // 2,00,000 - 1,80,000 = 20,000 left; the 25% cap alone would allow 50.
    expect(positionSize(signal, account, riskConfig)).toMatchObject({
      byValue: 50,
      byCapital: 20,
      quantity: 20,
    });
  });

  it.each([
    [199, true],
    [200, false],
  ])('CAPITAL_AVAILABLE with %s shares at 1,000 held: %s', (quantity, ok) => {
    expect(
      check(capitalAvailable, { openPositions: [held({ quantity })] }),
    ).toBe(ok);
  });
});

describe('TOTAL_OPEN_RISK (daily loss limit 4,000, this trade risks 500)', () => {
  it('adds the loss so far and every stop', () => {
    expect(
      lossIfAllStopsHit(
        riskAccount({
          realizedPnl: -1_000,
          unrealizedPnl: -200,
          openPositions: [held()],
          pending: [waiting],
        }),
      ),
    ).toBe(1_900);
  });

  it.each([
    [-3_000, true],
    [-3_001, false],
  ])('realized %s with one open trade risking 500: %s', (realizedPnl, ok) => {
    expect(check(totalOpenRisk, { realizedPnl, openPositions: [held()] })).toBe(
      ok,
    );
  });

  it('a profit earlier in the day does not allow more risk', () => {
    const wide = held({ quantity: 90, stopLoss: 960 });
    expect(check(totalOpenRisk, { openPositions: [wide] })).toBe(false);
    expect(
      check(totalOpenRisk, { realizedPnl: 5_000, openPositions: [wide] }),
    ).toBe(false);
  });
});
