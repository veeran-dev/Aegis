import { riskConfig } from '../config/risk';
import { computeCharges, ratesFor } from '../shared/charges';
import {
  riskAccount,
  riskMarket,
  riskSignal,
  istTime,
} from '../../test/factories/risk';
import type { Position } from '../types/order';
import type { AccountState, PendingEntry } from '../types/risk';
import type { Signal } from '../types/signal';
import {
  RISK_CHECKS,
  asmGsm,
  circuitCheck,
  costToRisk,
  dailyLossLimit,
  depthCheck,
  feedHealthy,
  highImpactNews,
  killSwitchOff,
  lossStreak,
  marginAvailable,
  maxOpenPositions,
  maxPositionValue,
  maxStopDistance,
  maxTradesPerDay,
  minRewardRisk,
  minStopDistance,
  onePositionPerSymbol,
  oneSectorPosition,
  priceSanity,
  riskPerTrade,
  signalFresh,
  spreadCheck,
  stopLossPresent,
  symbolCooldown,
  timeWindow,
  type CheckInput,
  type RiskCheck,
} from './checks';
import type { MarketView } from './ports';
import { positionSize } from './sizer';

function input(
  parts: {
    signal?: Partial<Signal>;
    account?: Partial<AccountState>;
    market?: Partial<MarketView>;
  } = {},
): CheckInput {
  const signal = riskSignal(parts.signal);
  const account = riskAccount(parts.account);
  return {
    signal,
    account,
    market: riskMarket(parts.market),
    cfg: riskConfig,
    size: positionSize(signal, account, riskConfig),
  };
}

const passes = (check: RiskCheck, parts?: Parameters<typeof input>[0]) =>
  check(input(parts)).passed;

const open = (symbol: string, id = symbol): Position =>
  ({ id, symbol, signalId: `s-${id}` } as Position);

const waiting = (symbol: string): PendingEntry => ({
  signalId: 'p',
  symbol,
  side: 'BUY',
  quantity: 10,
  entry: 100,
  stopLoss: 99,
  expiresAt: istTime('10:35:00'),
});

describe('risk checks (baseline)', () => {
  it('a healthy BUY signal passes every check', () => {
    const results = RISK_CHECKS.map((check) => check(input()));

    expect(results.filter((r) => !r.passed)).toEqual([]);
    expect(new Set(results.map((r) => r.id)).size).toBe(RISK_CHECKS.length);
  });
});

describe('KILL_SWITCH / DAILY_LOSS_LIMIT / LOSS_STREAK', () => {
  it('KILL_SWITCH rejects while the kill switch is on', () => {
    expect(passes(killSwitchOff, { account: { killSwitch: true } })).toBe(
      false,
    );
  });

  it.each([
    [3_999.99, true], // limit 2% of 2,00,000 = 4,000
    [4_000, false],
  ])(
    'DAILY_LOSS_LIMIT: realized+unrealized loss %s -> passed=%s',
    (loss, expected) => {
      expect(
        passes(dailyLossLimit, {
          account: { realizedPnl: -loss + 1_000, unrealizedPnl: -1_000 },
        }),
      ).toBe(expected);
    },
  );

  it('DAILY_LOSS_LIMIT counts unrealized profit against realized loss', () => {
    expect(
      passes(dailyLossLimit, {
        account: { realizedPnl: -5_000, unrealizedPnl: 2_000 },
      }),
    ).toBe(true);
  });

  it.each([
    [2, true],
    [3, false],
  ])(
    'LOSS_STREAK: %s losses in a row -> passed=%s',
    (lossesInARow, expected) => {
      expect(passes(lossStreak, { account: { lossesInARow } })).toBe(expected);
    },
  );
});

describe('MAX_TRADES_DAY / MAX_OPEN_POSITIONS / ONE_POSITION_PER_SYMBOL', () => {
  it.each([
    [4, 0, true],
    [5, 0, false],
    [4, 1, false], // a pending entry counts as a trade
  ])(
    'MAX_TRADES_DAY: %s trades + %s pending -> passed=%s',
    (tradesToday, pending, expected) => {
      const pendingEntries = Array.from({ length: pending }, (_, i) => ({
        ...waiting(`NSE:P${i}`),
        signalId: `p${i}`,
      }));

      expect(
        passes(maxTradesPerDay, {
          account: { tradesToday, pending: pendingEntries },
        }),
      ).toBe(expected);
    },
  );

  it('MAX_OPEN_POSITIONS counts open positions and pending entries together', () => {
    expect(
      passes(maxOpenPositions, { account: { openPositions: [open('NSE:A')] } }),
    ).toBe(true);
    expect(
      passes(maxOpenPositions, {
        account: { openPositions: [open('NSE:A'), open('NSE:B')] },
      }),
    ).toBe(false);
    expect(
      passes(maxOpenPositions, {
        account: {
          openPositions: [open('NSE:A')],
          pending: [waiting('NSE:B')],
        },
      }),
    ).toBe(false);
  });

  it('SECTOR_LIMIT rejects while another stock of the sector is open or pending', () => {
    expect(passes(oneSectorPosition)).toBe(true);
    expect(
      passes(oneSectorPosition, {
        market: {
          relatedHolding: { symbol: 'NSE:INFY', reason: 'same sector (IT)' },
        },
      }),
    ).toBe(false);
  });

  it('ONE_POSITION_PER_SYMBOL rejects an open or pending position in the same symbol', () => {
    expect(
      passes(onePositionPerSymbol, {
        account: { openPositions: [open('NSE:TCS')] },
      }),
    ).toBe(false);
    expect(
      passes(onePositionPerSymbol, {
        account: {
          pending: [waiting('NSE:TCS')],
        },
      }),
    ).toBe(false);
    expect(
      passes(onePositionPerSymbol, {
        account: { openPositions: [open('NSE:INFY')] },
      }),
    ).toBe(true);
  });
});

describe('TIME_WINDOW / SIGNAL_FRESH', () => {
  it.each([
    ['09:29:59', false],
    ['09:30:00', true],
    ['14:44:59', true],
    ['14:45:00', false],
  ])('TIME_WINDOW at %s -> passed=%s', (time, expected) => {
    expect(passes(timeWindow, { market: { now: istTime(time) } })).toBe(
      expected,
    );
  });

  it.each([
    ['fresh', '10:30:00', true],
    ['age exactly one candle', '10:34:50', true], // created 10:29:50 + 5 min
    ['older than one candle', '10:34:51', false],
  ])('SIGNAL_FRESH: %s', (_name, now, expected) => {
    expect(
      passes(signalFresh, {
        signal: { validUntil: istTime('10:40:00') },
        market: { now: istTime(now) },
      }),
    ).toBe(expected);
  });

  it('SIGNAL_FRESH rejects a signal past its validUntil even if young', () => {
    expect(
      passes(signalFresh, {
        signal: { validUntil: istTime('10:29:59') },
        market: { now: istTime('10:30:00') },
      }),
    ).toBe(false);
  });
});

describe('STOP_LOSS_PRESENT / stop distance / reward-risk', () => {
  it.each([
    ['BUY with stop above entry', { stopLoss: 1_008, riskPerShare: 8 }],
    [
      'SELL with stop below entry',
      { side: 'SELL' as const, stopLoss: 992, riskPerShare: 8 },
    ],
    ['no stop (0)', { stopLoss: 0, riskPerShare: 1_000 }],
    ['NaN stop', { stopLoss: Number.NaN, riskPerShare: 8 }],
    ['riskPerShare does not match the stop', { riskPerShare: 3 }],
  ])('STOP_LOSS_PRESENT rejects %s', (_name, signal) => {
    expect(passes(stopLossPresent, { signal })).toBe(false);
  });

  it('STOP_LOSS_PRESENT accepts a correct SELL signal', () => {
    expect(
      passes(stopLossPresent, {
        signal: {
          side: 'SELL',
          stopLoss: 1_008,
          riskPerShare: 8,
          t1: 992,
          t2: 984,
        },
      }),
    ).toBe(true);
  });

  it.each([
    [2.99, false], // 0.299% < 0.3%
    [3, true],
    [15, true], // 1.5%
    [15.01, false],
  ])(
    'MIN/MAX_STOP_DISTANCE with a risk of %s on a 1,000 entry',
    (risk, expected) => {
      const signal = { stopLoss: 1_000 - risk, riskPerShare: risk };

      expect(
        passes(risk < 9 ? minStopDistance : maxStopDistance, { signal }),
      ).toBe(expected);
    },
  );

  it.each([
    [1_012, true], // 1.5R
    [1_011.99, false],
  ])('MIN_REWARD_RISK: T2 %s (risk 8) -> passed=%s', (t2, expected) => {
    expect(passes(minRewardRisk, { signal: { t2 } })).toBe(expected);
  });

  it('MIN_REWARD_RISK for SELL measures the reward downwards', () => {
    const sell = {
      side: 'SELL' as const,
      stopLoss: 1_008,
      riskPerShare: 8,
      t2: 988,
    };

    expect(passes(minRewardRisk, { signal: sell })).toBe(true);
    expect(passes(minRewardRisk, { signal: { ...sell, t2: 1_020 } })).toBe(
      false,
    );
  });

  it.each([
    [{ t2: 1_012 }, 'reward/risk 1.50 >= 1.5; blended 1.25R'],
    [
      { side: 'SELL' as const, stopLoss: 1_008, riskPerShare: 8, t2: 984 },
      'reward/risk 2.00 >= 1.5; blended 1.50R',
    ],
  ])(
    'reports blended reward without changing the T2 gate',
    (signal, detail) => {
      expect(minRewardRisk(input({ signal }))).toMatchObject({
        passed: true,
        detail,
      });
    },
  );
});

describe('COST_TO_RISK', () => {
  it.each([
    [300, 0.003, false],
    [300, 0.006, false],
    [1_500, 0.003, false],
    [1_500, 0.012, true],
    [3_000, 0.003, false],
    [3_000, 0.006, false],
  ])(
    'entry %s with stop fraction %s -> passed=%s',
    (entry, fraction, expected) => {
      const risk = entry * fraction;
      const check = costToRisk(
        input({
          signal: {
            entry,
            stopLoss: entry - risk,
            riskPerShare: risk,
            t2: entry + 2 * risk,
          },
          account: { capital: 200_000 },
        }),
      );

      expect(check.passed).toBe(expected);
      expect(check.detail).toMatch(/charges ₹[\d.]+, risk ₹[\d.]+, [\d.]+R/);
    },
  );

  it('passes at exactly the configured limit and rejects just above it', () => {
    const charges = computeCharges(
      50_000,
      50_800,
      ratesFor('2026-12-17'),
    ).total;
    const exactRisk = charges / (50 * riskConfig.maxCostToRiskR);
    const check = (risk: number) =>
      costToRisk(
        input({
          signal: { stopLoss: 1_000 - risk, riskPerShare: risk, t2: 1_016 },
        }),
      );

    expect(charges / (50 * exactRisk)).toBeCloseTo(0.15, 12);
    expect(check(exactRisk).passed).toBe(true);
    expect(check(exactRisk - 0.001).passed).toBe(false);
  });

  it('uses the larger exit value and the correct buy and sell legs for shorts', () => {
    const signal = {
      side: 'SELL' as const,
      stopLoss: 1_012,
      riskPerShare: 12,
      t2: 976,
    };
    const check = costToRisk(input({ signal }));
    const charges = computeCharges(
      50 * 1_012,
      50 * 1_000,
      ratesFor('2026-12-17'),
    ).total;

    expect(check.detail).toContain(`charges ₹${charges.toFixed(2)}`);
    expect(check.detail).toContain(`risk ₹600.00`);
    expect(check.passed).toBe(true);
  });

  it('uses the IST date rather than the UTC date for the rates', () => {
    const check = costToRisk(
      input({ market: { now: new Date('2024-09-30T20:00:00.000Z') } }),
    );

    expect(check.passed).toBe(true);
  });

  it('rejects invalid prices and zero-sized positions', () => {
    expect(passes(costToRisk, { signal: { t2: Number.NaN } })).toBe(false);
    expect(passes(costToRisk, { account: { availableMargin: 0 } })).toBe(false);
    expect(passes(costToRisk, { signal: { stopLoss: 1_000 } })).toBe(false);
  });
});

describe('sizing-backed checks', () => {
  it('RISK_PER_TRADE rejects when even one share risks more than the budget', () => {
    expect(
      passes(riskPerTrade, {
        signal: { entry: 5_000, stopLoss: 2_000, riskPerShare: 3_000 },
      }),
    ).toBe(false);
  });

  it('MAX_POSITION_VALUE rejects when one share exceeds the position cap', () => {
    expect(
      passes(maxPositionValue, {
        signal: { entry: 60_000, stopLoss: 59_900, riskPerShare: 100 },
      }),
    ).toBe(false);
  });

  it.each([
    [200, true], // exactly one share: 1,000 x 0.2
    [199.99, false],
    [Number.NaN, false],
  ])(
    'MARGIN_AVAILABLE with %s available -> passed=%s',
    (availableMargin, expected) => {
      expect(passes(marginAvailable, { account: { availableMargin } })).toBe(
        expected,
      );
    },
  );
});

describe('market-data checks', () => {
  it.each([
    [1_005, true], // 0.5% from 1,000... entry 1,000 vs LTP 1,005 = 0.4975%
    [1_005.1, false],
    [995.1, true],
    [995, false],
  ])('PRICE_SANITY with LTP %s -> passed=%s', (ltp, expected) => {
    const quote = { ...riskMarket().quote, ltp };

    expect(passes(priceSanity, { market: { quote } })).toBe(expected);
  });

  it('PRICE_SANITY fails closed without a quote', () => {
    expect(passes(priceSanity, { market: { quote: undefined } })).toBe(false);
  });

  it.each([
    [1_000.5, 1_001.5, true], // exactly 0.1% of the 1,000.5 LTP
    [1_000.5, 1_001.6, false],
    [1_001, 1_000, false], // crossed market
  ])(
    'SPREAD_CHECK bid %s ask %s -> passed=%s',
    (bestBid, bestAsk, expected) => {
      const quote = { ...riskMarket().quote, ltp: 1_000.5, bestBid, bestAsk };

      expect(passes(spreadCheck, { market: { quote } })).toBe(expected);
    },
  );

  it('SPREAD_CHECK fails closed without bid/ask', () => {
    const quote = { ltp: 1_000, upperCircuit: 1_200, lowerCircuit: 800 };

    expect(passes(spreadCheck, { market: { quote } })).toBe(false);
  });

  it('DEPTH_CHECK needs 3 x quantity on the side we trade against', () => {
    // qty 50 -> need 150: a BUY looks at the sell side
    const base = riskMarket().quote;

    expect(
      passes(depthCheck, {
        market: { quote: { ...base, ltp: 1_000.5, depthSellQty: 150 } },
      }),
    ).toBe(true);
    expect(
      passes(depthCheck, {
        market: { quote: { ...base, ltp: 1_000.5, depthSellQty: 149 } },
      }),
    ).toBe(false);
    expect(
      passes(depthCheck, {
        signal: {
          side: 'SELL',
          stopLoss: 1_008,
          riskPerShare: 8,
          t1: 992,
          t2: 984,
        },
        market: {
          quote: {
            ...base,
            ltp: 1_000.5,
            depthBuyQty: 100,
            depthSellQty: 9_999,
          },
        },
      }),
    ).toBe(false);
  });

  it.each([
    [1_200, 800, true],
    [1_019, 800, false], // upper circuit 1.9% away
    [1_020, 800, true], // exactly 2%
    [1_200, 981, false], // lower circuit 1.9% away
  ])(
    'CIRCUIT_CHECK upper %s lower %s -> passed=%s',
    (upperCircuit, lowerCircuit, expected) => {
      const quote = {
        ...riskMarket().quote,
        ltp: 1_000,
        upperCircuit,
        lowerCircuit,
      };

      expect(passes(circuitCheck, { market: { quote } })).toBe(expected);
    },
  );

  it('CIRCUIT_CHECK fails closed when the limits are unknown', () => {
    expect(passes(circuitCheck, { market: { quote: { ltp: 1_000 } } })).toBe(
      false,
    );
  });

  it('ASM_GSM rejects restricted symbols', () => {
    expect(passes(asmGsm, { market: { restricted: true } })).toBe(false);
  });

  it('FEED_HEALTH needs a HEALTHY feed', () => {
    expect(passes(feedHealthy, { market: { feed: 'DEGRADED' } })).toBe(false);
    expect(passes(feedHealthy, { market: { feed: undefined } })).toBe(false);
  });
});

describe('HIGH_IMPACT_NEWS', () => {
  const news = (overrides = {}) => ({
    symbol: 'NSE:TCS',
    impact: 'HIGH' as const,
    sentiment: -0.8,
    at: istTime('10:10:00'),
    ...overrides,
  });

  it('rejects a BUY with HIGH-impact negative news in the last 30 minutes', () => {
    expect(passes(highImpactNews, { market: { recentNews: [news()] } })).toBe(
      false,
    );
  });

  it.each([
    ['older than 30 minutes', news({ at: istTime('09:59:59') })],
    ['positive news for a BUY', news({ sentiment: 0.8 })],
    ['MEDIUM impact', news({ impact: 'MEDIUM' })],
    ['another symbol', news({ symbol: 'NSE:INFY' })],
  ])('allows a BUY with %s', (_name, item) => {
    expect(passes(highImpactNews, { market: { recentNews: [item] } })).toBe(
      true,
    );
  });

  it('exactly 30 minutes old still counts', () => {
    expect(
      passes(highImpactNews, {
        market: { recentNews: [news({ at: istTime('10:00:00') })] },
      }),
    ).toBe(false);
  });

  it('rejects a SELL with HIGH-impact positive news', () => {
    const sell = {
      side: 'SELL' as const,
      stopLoss: 1_008,
      riskPerShare: 8,
      t1: 992,
      t2: 984,
    };

    expect(
      passes(highImpactNews, {
        signal: sell,
        market: { recentNews: [news({ sentiment: 0.7 })] },
      }),
    ).toBe(false);
  });
});

describe('COOLDOWN', () => {
  it.each([
    ['no stop-out', undefined, true],
    ['14 minutes after a stop-out', '10:16:00', false],
    ['exactly 15 minutes after', '10:15:00', true],
  ])('%s', (_name, stoppedAt, expected) => {
    const lastStopOutAt: Record<string, Date> = {};
    if (stoppedAt) lastStopOutAt['NSE:TCS'] = istTime(stoppedAt);

    expect(passes(symbolCooldown, { account: { lastStopOutAt } })).toBe(
      expected,
    );
  });

  it('only applies to the same symbol', () => {
    expect(
      passes(symbolCooldown, {
        account: { lastStopOutAt: { 'NSE:INFY': istTime('10:29:00') } },
      }),
    ).toBe(true);
  });
});
