import { riskConfig } from '../config/risk';
import { inPlayPlan, type InPlayPlan } from './plan';
import {
  chargesPct,
  findTrades,
  netRows,
  summarise,
  verdict,
  withinRiskLimits,
  type Bar,
  type Days,
  type Trade,
} from './stocksInPlay';

const PLAN: InPlayPlan = inPlayPlan;

const time = (i: number): string => {
  const minutes = 9 * 60 + 15 + i * 15;
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(
    minutes % 60,
  ).padStart(2, '0')}`;
};

/** 25 quiet candles at `price`; `changes` replaces some of them. */
const session = (
  price: number,
  changes: Record<number, [number, number, number, number]> = {},
  firstVolume = 200_000,
): Bar[] =>
  Array.from({ length: 25 }, (_, i) => {
    const [o, h, l, c] = changes[i] ?? [price, price + 1, price - 1, price];
    return [time(i), o, h, l, c, i === 0 ? firstVolume : 200_000];
  });

const DAY = '2026-02-02';
const history = (price: number): Record<string, Bar[]> =>
  Object.fromEntries(
    Array.from({ length: 21 }, (_, i) => [
      `2026-01-${String(i + 1).padStart(2, '0')}`,
      session(price),
    ]),
  );
const index: Days = { ...history(25_000), [DAY]: session(25_000) };
const stock = (today: Bar[]): Days => ({ ...history(500), [DAY]: today });

/** Breaks out at the 10:00 close (candle 3) and then trades at 510. */
const breakout = (volume = 300_000, close = 510): Bar[] =>
  session(
    510,
    {
      0: [500, 502, 498, 500],
      1: [500, 502, 498, 500],
      2: [500, 501, 499, 500],
      3: [500, close, 500, close],
    },
    volume,
  );

describe('findTrades', () => {
  it('enters on the next open and holds to 15:15', () => {
    const [trade, ...others] = findTrades('ABC', stock(breakout()), index);

    expect(others).toEqual([]);
    expect(trade).toMatchObject({
      date: DAY,
      time: '10:15',
      side: 'BUY',
      inPlay: true,
      openingVolumeRatio: 1.5,
      entry: 510,
      stop: 498,
      exit: 510,
      exitTime: '15:15',
      grossPct: 0,
    });
    expect(trade.strengthPct).toBeCloseTo(2, 5);
  });

  it.each([
    ['opening volume just below 1.5 times normal', breakout(299_000)],
    ['a move of exactly 1% against a flat Nifty', breakout(300_000, 505)],
  ])('is not in play with %s', (_, today) => {
    expect(findTrades('ABC', stock(today), index)[0].inPlay).toBe(false);
  });

  it('measures strength against Nifty, in the direction of the trade', () => {
    const rising = {
      ...index,
      [DAY]: session(25_000, { 3: [25_000, 25_300, 25_000, 25_300] }),
    };
    const [trade] = findTrades('ABC', stock(breakout()), rising);
    expect(trade.strengthPct).toBeCloseTo(0.8, 5);

    const down = breakout().map(
      ([t, o, h, l, c, v]): Bar => [
        t,
        1000 - o,
        1000 - l,
        1000 - h,
        1000 - c,
        v,
      ],
    );
    const [short] = findTrades('ABC', stock(down), index);
    expect(short).toMatchObject({ side: 'SELL', stop: 502, inPlay: true });
  });

  it('exits at the stop, or at the open when it gaps past it', () => {
    const hit = [...breakout()];
    hit[10] = [time(10), 505, 505, 497, 499, 1];
    const gapped = [...breakout()];
    gapped[10] = [time(10), 495, 499, 494, 499, 1];

    expect(findTrades('ABC', stock(hit), index)[0]).toMatchObject({
      exit: 498,
      exitTime: '11:45',
    });
    expect(findTrades('ABC', stock(gapped), index)[0].exit).toBe(495);
  });

  it('takes the 12:00 close but nothing later', () => {
    const at = (i: number) =>
      session(500, {
        [i]: [500, 510, 500, 510],
        [i + 1]: [510, 510, 509, 510],
      });

    expect(findTrades('ABC', stock(at(10)), index)).toHaveLength(1);
    expect(findTrades('ABC', stock(at(11)), index)).toHaveLength(0);
  });

  it('skips days that are not eligible', () => {
    const cheap = Object.fromEntries(
      Object.entries(stock(breakout())).map(([d, bars]) => [
        d,
        bars.map(
          ([t, o, h, l, c, v]): Bar => [t, o / 6, h / 6, l / 6, c / 6, v],
        ),
      ]),
    );
    const thin = Object.fromEntries(
      Object.entries(stock(breakout())).map(([d, bars]) => [
        d,
        bars.map(([t, o, h, l, c, v]): Bar => [t, o, h, l, c, v / 100]),
      ]),
    );
    const split = breakout().map(
      ([t, o, h, l, c, v]): Bar => [t, o / 2, h / 2, l / 2, c / 2, v],
    );

    expect(findTrades('ABC', cheap, index)).toEqual([]);
    expect(findTrades('ABC', thin, index)).toEqual([]);
    expect(findTrades('ABC', stock(split), index)).toEqual([]);
    expect(findTrades('ABC', stock(breakout().slice(0, 20)), index)).toEqual(
      [],
    );
  });
});

const trade = (overrides: Partial<Trade> = {}): Trade => ({
  symbol: 'ABC',
  date: '2026-02-02',
  time: '10:15',
  side: 'BUY',
  inPlay: true,
  openingVolumeRatio: 2,
  strengthPct: 2,
  entry: 500,
  stop: 495,
  exit: 505,
  exitTime: '15:15',
  grossPct: 1,
  ...overrides,
});

describe('costs and statistics', () => {
  it('takes real charges and slippage off every trade', () => {
    expect(chargesPct(trade(), 50_000)).toBeCloseTo(0.107, 2);
    expect(netRows([trade()], 0.15)[0].pct).toBeCloseTo(0.743, 2);
  });

  it('counts days, not trades, as independent', () => {
    const spread = Array.from({ length: 40 }, (_, i) => ({
      date: `d${i}`,
      pct: i % 2 ? 1 : 0,
    }));
    const clustered = spread.map((r, i) => ({ ...r, date: `d${i % 2}` }));

    expect(summarise(spread).average).toBeCloseTo(0.5);
    expect(summarise(clustered).t).toBeLessThan(summarise(spread).t / 3);
    expect(summarise([])).toEqual({ trades: 0, average: 0, t: 0, winPct: 0 });
  });
});

describe('verdict', () => {
  /** One trade a day over both halves, alternating around `grossPct`. */
  const many = (count: number, grossPct: number): Trade[] =>
    Array.from({ length: count }, (_, i) =>
      trade({
        date: new Date(Date.parse('2024-11-01') + i * 86_400_000)
          .toISOString()
          .slice(0, 10),
        grossPct: grossPct + (i % 2 ? 0.5 : -0.5),
      }),
    );
  const failedChecks = (trades: Trade[]) =>
    verdict(trades)
      .checks.map((c, i) => (c.passed ? -1 : i))
      .filter((i) => i >= 0);

  it('passes only when every check passes', () => {
    expect(verdict(many(600, 0.6)).passed).toBe(true);
    expect(failedChecks(many(499, 0.6))).toEqual([0]);
    expect(verdict(many(600, 0.2)).passed).toBe(false);
  });

  it('fails when one half loses or a few days make all the profit', () => {
    const oneHalf = many(600, 0.8).map((t) =>
      t.date >= PLAN.secondHalfFrom ? { ...t, grossPct: 0.1 } : t,
    );
    const lucky = many(600, 0.24).map((t, i) =>
      i % 120 === 0 ? { ...t, grossPct: 20 } : t,
    );

    expect(failedChecks(oneHalf)).toEqual([2]);
    expect(failedChecks(lucky)).toContain(3);
  });

  it('ignores trades that were not in play', () => {
    const others = many(600, 0.6).map((t) => ({ ...t, inPlay: false }));
    expect(verdict(others).passed).toBe(false);
  });
});

describe('withinRiskLimits', () => {
  const at = (symbol: string, overrides: Partial<Trade> = {}) =>
    trade({ symbol, ...overrides });

  it('prefers the highest opening volume and frees a place after an exit', () => {
    const taken = withinRiskLimits(
      [
        at('LOW', { openingVolumeRatio: 1.6 }),
        at('HIGH', { openingVolumeRatio: 5, exitTime: '10:30' }),
        at('MID', { openingVolumeRatio: 3 }),
        at('FULL', { time: '10:30' }),
        at('LATER', { time: '10:45' }),
      ],
      riskConfig,
    );
    expect(taken.map((t) => t.symbol)).toEqual(['HIGH', 'MID', 'LATER']);
  });

  it('drops stops outside the limits', () => {
    const list = [
      at('WIDE', { stop: 492 }),
      at('TIGHT', { stop: 499 }),
      at('EDGE', { stop: 492.5 }),
    ];
    expect(withinRiskLimits(list, riskConfig).map((t) => t.symbol)).toEqual([
      'EDGE',
    ]);
  });
});

describe('the plan', () => {
  it('leaves out all 46 stocks the idea was found on', () => {
    expect(new Set(PLAN.alreadySeen).size).toBe(46);
  });
});
