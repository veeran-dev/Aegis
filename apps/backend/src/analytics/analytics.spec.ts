import { riskSignal } from '../../test/factories/risk';
import { istTime } from '../../test/factories/risk';
import type { Candle } from '../types/candle';
import type { Position } from '../types/order';
import { computeCosts, ratesFor } from './costs';
import {
  breakdown,
  dailySharpe,
  equityCurve,
  maxDrawdown,
  summarize,
} from './metrics';
import {
  alignmentOf,
  buildTradeFact,
  excursions,
  newsBucketOf,
  timeBucketOf,
} from './tradeFacts';
import type { TradeFact } from './types';

const signal = riskSignal({
  id: 'sig-1',
  entry: 500.65,
  stopLoss: 497.7,
  t2: 505.5,
  regime: 'TREND_UP',
  newsScore: 0.6,
});

const position = (overrides: Partial<Position> = {}): Position => ({
  id: 'pos-1',
  signalId: 'sig-1',
  symbol: 'NSE:TCS',
  side: 'BUY',
  state: 'CLOSED',
  quantity: 50,
  entryPrice: 500.7,
  stopLoss: 497.7,
  t1: 503.6,
  t2: 505.5,
  exitPrice: 505.4,
  exitReason: 'TARGET',
  realizedPnl: 235,
  openedAt: istTime('10:05:00'),
  closedAt: istTime('11:20:00'),
  ...overrides,
});

const candle = (start: string, low: number, high: number): Candle =>
  ({
    symbol: 'NSE:TCS',
    timeframe: '5m',
    start: istTime(start),
    end: istTime(start),
    open: low,
    high,
    low,
    close: high,
    volume: 1,
    vwapNumerator: 0,
    tickCount: 1,
  } as unknown as Candle);

describe('computeCosts', () => {
  it('computes each charge and caps brokerage per order', () => {
    const rate = ratesFor('2026-12-17');

    const costs = computeCosts(25_000, 25_200, rate);

    expect(costs.brokerage).toBeCloseTo(15.06, 2);
    expect(costs.stt).toBeCloseTo(6.3, 2);
    expect(costs.stampDuty).toBeCloseTo(0.75, 2);
    expect(costs.total).toBeCloseTo(
      costs.brokerage +
        costs.stt +
        costs.exchangeTxn +
        costs.sebiFee +
        costs.stampDuty +
        costs.gst,
      1,
    );
    expect(computeCosts(1_000_000, 1_000_000, rate).brokerage).toBe(40);
  });

  it('picks the rates in force on the date and fails before any exist', () => {
    expect(ratesFor('2026-02-28').effectiveFrom).toBe('2024-10-01');
    expect(ratesFor('2026-03-01').effectiveFrom).toBe('2026-03-01');
    expect(ratesFor('2026-03-01').exchangeTxnPct).toBe(0.0000307);
    expect(() => ratesFor('2020-01-01')).toThrow('No cost rates');
  });
});

describe('buildTradeFact', () => {
  it('derives costs, R, slippage, buckets and alignment', () => {
    const fact = buildTradeFact({
      position: position(),
      signal,
      mode: 'paper',
      candles: [candle('10:05:00', 499.9, 501), candle('10:10:00', 500.5, 504)],
    });

    expect(fact).toMatchObject({
      tradeDate: '2026-12-17',
      riskPerShare: 3,
      riskAmount: 150,
      entrySlippage: expect.closeTo(0.05, 8),
      exitSlippage: expect.closeTo(0.1, 8),
      timeBucket: '10:00-11:00',
      alignment: 'WITH',
      newsBucket: 'STRONG_POS',
      holdingMinutes: 75,
    });
    expect(fact?.netPnl).toBeCloseTo(235 - (fact?.costs.total ?? 0), 8);
    expect(fact?.rMultiple).toBeCloseTo((fact?.netPnl ?? 0) / 150, 8);
    expect(fact?.maeR).toBeCloseTo((499.9 - 500.7) / 3, 8);
    expect(fact?.mfeR).toBeCloseTo((504 - 500.7) / 3, 8);
  });

  it('mirrors for shorts and ignores positions that are not closed', () => {
    const short = buildTradeFact({
      position: position({
        side: 'SELL',
        entryPrice: 500,
        exitPrice: 497,
        stopLoss: 503,
        realizedPnl: 150,
      }),
      signal: riskSignal({
        id: 'sig-1',
        side: 'SELL',
        entry: 500,
        stopLoss: 503,
        regime: 'TREND_UP',
        newsScore: 0.6,
      }),
      mode: 'paper',
      candles: [],
    });

    expect(short).toMatchObject({
      alignment: 'AGAINST',
      newsBucket: 'STRONG_NEG',
      riskPerShare: 3,
    });
    expect(
      buildTradeFact({
        position: position({ exitPrice: undefined }),
        signal,
        mode: 'paper',
        candles: [],
      }),
    ).toBeUndefined();
  });
});

describe('buckets and excursions', () => {
  it("buckets entry times and news from the trade's point of view", () => {
    expect(timeBucketOf(istTime('09:45:00'))).toBe('09:30-10:00');
    expect(timeBucketOf(istTime('14:44:00'))).toBe('14:00-14:45');
    expect(timeBucketOf(istTime('14:50:00'))).toBe('OTHER');
    expect(newsBucketOf(0, 'BUY')).toBe('NONE');
    expect(newsBucketOf(0.1, 'BUY')).toBe('NEUTRAL');
    expect(newsBucketOf(0.3, 'SELL')).toBe('NEG');
    expect(alignmentOf('BUY', 'SIDEWAYS')).toBe('SIDEWAYS');
  });

  it('measures excursions in R and never reports positive adverse or negative favourable', () => {
    expect(excursions('BUY', 100, 2, [{ low: 101, high: 104 }])).toEqual({
      maeR: 0,
      mfeR: 2,
    });
    expect(excursions('SELL', 100, 2, [{ low: 97, high: 101 }])).toEqual({
      maeR: -0.5,
      mfeR: 1.5,
    });
  });
});

const fact = (overrides: Partial<TradeFact>): TradeFact => ({
  ...(buildTradeFact({
    position: position(),
    signal,
    mode: 'paper',
    candles: [],
  }) as TradeFact),
  ...overrides,
});

describe('metrics', () => {
  const trades = [
    fact({
      tradeDate: '2026-12-15',
      netPnl: 300,
      grossPnl: 310,
      rMultiple: 2,
      setup: 'ORB',
    }),
    fact({
      tradeDate: '2026-12-15',
      netPnl: -150,
      grossPnl: -140,
      rMultiple: -1,
      setup: 'ORB',
    }),
    fact({
      tradeDate: '2026-12-16',
      netPnl: -160,
      grossPnl: -150,
      rMultiple: -1.1,
      setup: 'VWAP_PULLBACK',
    }),
    fact({
      tradeDate: '2026-12-17',
      netPnl: 100,
      grossPnl: 110,
      rMultiple: 0.7,
      setup: 'ORB',
    }),
  ];

  it('summarises win rate, expectancy, profit factor and streaks', () => {
    const s = summarize(trades);

    expect(s).toMatchObject({
      n: 4,
      winRate: 0.5,
      netPnl: 90,
      longestLosingStreak: 2,
      lowSample: true,
    });
    expect(s.expectancyR).toBeCloseTo(0.15, 8);
    expect(s.profitFactor).toBeCloseTo(400 / 310, 8);
    expect(summarize([]).profitFactor).toBeNull();
  });

  it('builds the equity curve, drawdown and Sharpe from daily P&L', () => {
    const curve = equityCurve(trades, 200_000);

    expect(curve.map((p) => p.equity)).toEqual([200_150, 199_990, 200_090]);
    expect(maxDrawdown(curve).amount).toBe(-160);
    expect(dailySharpe(curve)).not.toBeNull();
    expect(dailySharpe(curve.slice(0, 1))).toBeNull();
  });

  it('breaks down by a dimension, best group first', () => {
    const rows = breakdown(trades, 'setup');

    expect(rows.map((r) => r.key)).toEqual(['ORB', 'VWAP_PULLBACK']);
    expect(rows[0].summary.n).toBe(3);
  });
});
