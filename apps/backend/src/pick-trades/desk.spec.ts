import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { kiteTickEvent } from '../../test/factories/tick';
import { RecordingLogger } from '../../test/mocks/memoryEventStore';
import { SimClock } from '../clock/simClock';
import { loadTradingEnv } from '../config/env';
import type { SwingAction } from '../swing/types';
import type { NewsScore } from '../types/news';
import type { NormalizedTick } from '../types/tick';
import { PickDesk, type PickTradesStore } from './desk';
import { exitPrices, lastSession, marketFill, resultOf } from './plan';
import { PickTicks } from './ticks';
import type { PickTrade, PlannedPick } from './types';

const DAY = '2026-12-30';
const NEXT = '2026-12-31';
const at = (time: string, day = DAY) => new Date(`${day}T${time}+05:30`);

const SHORT: PlannedPick = {
  tradeDate: DAY,
  symbol: 'INOXWIND',
  company: 'Inox Wind Ltd.',
  industry: 'Capital Goods',
  place: 1,
  kind: 'INTRADAY',
  side: 'SELL',
  plannedQuantity: 600,
  stopPct: 1.5,
  targetPct: 3.75,
};
const SWING: PlannedPick = {
  ...SHORT,
  symbol: 'LODHA',
  industry: 'Realty',
  place: 6,
  kind: 'SWING',
  side: 'BUY',
  plannedQuantity: 27,
  stopPct: 7,
  targetPct: 14,
};

class MemoryStore implements PickTradesStore {
  readonly rows = new Map<string, PickTrade>();
  splits: SwingAction[] = [];
  failing = false;
  constructor(private readonly picks: PlannedPick[]) {}
  async chosen(day: string) {
    return this.picks.filter((p) => p.tradeDate === day);
  }
  async load(day: string) {
    return [...this.rows.values()]
      .filter(
        (t) =>
          t.tradeDate === day ||
          t.closedOn === day ||
          (t.tradeDate < day && ['OPEN', 'WAITING'].includes(t.status)),
      )
      .map((t) => ({ ...t }));
  }
  async save(t: PickTrade) {
    if (this.failing) throw new Error('database down');
    this.rows.set(`${t.tradeDate}:${t.symbol}`, { ...t });
  }
  async actions(from: string, to: string) {
    return this.splits.filter((a) => a.exDate >= from && a.exDate <= to);
  }
}

async function setup(
  picks: PlannedPick[] = [SHORT],
  options: {
    store?: MemoryStore;
    from?: Date;
    restricted?: string[];
    newsExit?: boolean;
  } = {},
) {
  const clock = new SimClock(options.from ?? at('08:50:00'));
  const store = options.store ?? new MemoryStore(picks);
  const logger = new RecordingLogger();
  const state = { kill: false };
  const desk = new PickDesk({
    clock,
    store,
    logger,
    circuits: async (list) =>
      Object.fromEntries(list.map((s) => [s, { upper: 1e6, lower: 0.01 }])),
    restricted: {
      isRestricted: (s) => options.restricted?.includes(s) ?? false,
    },
    killSwitchOn: () => state.kill,
    news: { read: true, exit: options.newsExit ?? false },
  });
  const watched = await desk.start();
  desk.onConnection(true);
  /** One tick at the given time, with a tight quote around the price. */
  const tick = (
    time: string,
    price: number,
    over: Partial<NormalizedTick> = {},
    day = DAY,
  ) => {
    clock.advanceTo(at(time, day));
    desk.onTick({
      symbol: 'NSE:INOXWIND',
      ts: at(time, day),
      price,
      cumVolume: 1,
      dayVwap: price,
      buyQty: 1,
      sellQty: 1,
      bestBid: price,
      bestAsk: price,
      depthBuyQty: 50_000,
      depthSellQty: 50_000,
      ...over,
    });
  };
  const trade = (symbol = 'INOXWIND') =>
    desk.view().trades.find((t) => t.symbol === symbol) as PickTrade;
  return { clock, store, logger, state, desk, watched, tick, trade };
}

describe('pick trade prices', () => {
  it('fills at the worse of the quote and the last price with slippage', () => {
    const quote = { price: 100, bestBid: 99.9, bestAsk: 100.1 };
    expect(marketFill('BUY', quote, 1)).toBe(100.1);
    expect(marketFill('SELL', quote, 1)).toBe(99.9);
    expect(marketFill('BUY', { price: 100 }, 1)).toBe(100.01);
    expect(marketFill('SELL', { price: 100 }, 1)).toBe(99.99);
  });

  it('never rounds the stop further away or the target closer', () => {
    for (const entry of [53.9, 85.55, 211, 1674.9, 26_625]) {
      for (const side of ['BUY', 'SELL'] as const) {
        const { stop, target } = exitPrices(
          { side, stopPct: 1.5, targetPct: 3.75 },
          entry,
        );
        const pct = (price: number) => (Math.abs(price - entry) / entry) * 100;
        expect(pct(stop)).toBeLessThanOrEqual(1.5 + 1e-9);
        expect(pct(target)).toBeGreaterThanOrEqual(3.75 - 1e-9);
        expect(side === 'BUY' ? stop < entry : stop > entry).toBe(true);
      }
    }
  });

  it('counts sessions and charges by kind', () => {
    expect(lastSession(DAY, 1)).toBe(DAY);
    expect(lastSession(DAY, 2)).toBe(NEXT);
    const trade = { side: 'BUY' as const, quantity: 100, entryPrice: 100 };
    const day = resultOf({ ...trade, kind: 'INTRADAY' }, 101, DAY);
    const held = resultOf({ ...trade, kind: 'SWING' }, 101, DAY);
    expect(day.grossPnl).toBe(100);
    expect(day.netPnl).toBeCloseTo(100 - day.charges, 2);
    expect(held.charges).toBeGreaterThan(day.charges);
    expect(
      resultOf({ ...trade, side: 'SELL', kind: 'INTRADAY' }, 101, DAY).grossPnl,
    ).toBe(-100);
  });
});

describe('PickDesk', () => {
  it('names the chosen stocks to stream and enters in the entry window', async () => {
    const { watched, tick, trade } = await setup();
    expect(watched).toEqual([
      { instrument: 'NSE:INOXWIND', company: 'Inox Wind Ltd.' },
    ]);
    tick('09:29:59', 54);
    expect(trade().status).toBe('WAITING');
    tick('09:30:00', 54);
    expect(trade()).toMatchObject({
      status: 'OPEN',
      quantity: 600,
      entryPrice: 53.99,
      exitBy: DAY,
    });
  });

  it('takes the target at its price and the stop with slippage', async () => {
    const won = await setup();
    won.tick('09:30:00', 54);
    const { targetPrice } = won.trade();
    won.tick('10:30:00', 51);
    expect(won.trade()).toMatchObject({
      status: 'CLOSED',
      exitReason: 'TARGET',
      exitPrice: targetPrice,
    });
    expect(won.trade().netPnl).toBeGreaterThan(1_000);

    const lost = await setup();
    lost.tick('09:30:00', 54);
    lost.tick('10:30:00', 55);
    expect(lost.trade()).toMatchObject({
      exitReason: 'STOP',
      exitPrice: 55.01,
    });
    expect(lost.trade().netPnl).toBeLessThan(-600);
  });

  it('closes intraday at 15:15 without waiting for a price', async () => {
    const { clock, tick, trade, store, desk } = await setup();
    tick('09:30:00', 54);
    tick('15:10:00', 53.5);
    clock.advanceTo(at('15:15:00'));
    expect(trade()).toMatchObject({ exitReason: 'TIME', exitPrice: 53.51 });
    await desk.stop();
    expect(store.rows.get(`${DAY}:INOXWIND`)?.status).toBe('CLOSED');
  });

  it.each([
    ['a wide spread', { bestBid: 53, bestAsk: 54 }, 'SPREAD_CHECK'],
    ['no depth', { depthBuyQty: 100 }, 'DEPTH_CHECK'],
  ])('does not enter with %s, and says why', async (_, over, id) => {
    const { clock, tick, trade } = await setup();
    tick('09:30:00', 54, over);
    expect(trade()).toMatchObject({ status: 'WAITING' });
    expect(trade().note).toContain(id);
    clock.advanceTo(at('10:00:05'));
    expect(trade()).toMatchObject({ status: 'SKIPPED', closedOn: DAY });
    expect(trade().note).toContain(id);
    tick('10:01:00', 54);
    expect(trade().status).toBe('SKIPPED');
  });

  it('obeys the kill switch, ASM/GSM, news and the feed', async () => {
    const killed = await setup();
    killed.state.kill = true;
    killed.tick('09:30:00', 54);
    expect(killed.trade().note).toContain('KILL_SWITCH');

    const listed = await setup([SHORT], { restricted: ['NSE:INOXWIND'] });
    listed.tick('09:30:00', 54);
    expect(listed.trade().note).toContain('ASM_GSM');

    const news = await setup();
    news.desk.onNews({
      symbol: 'NSE:INOXWIND',
      impact: 'HIGH',
      sentiment: 0.9,
      publishedAt: at('09:20:00'),
    } as NewsScore);
    news.tick('09:30:00', 54);
    expect(news.trade().note).toContain('HIGH_IMPACT_NEWS');

    const down = await setup();
    down.desk.onConnection(false);
    down.tick('09:30:00', 54);
    expect(down.trade().note).toContain('FEED_HEALTH');
  });

  it('the kill switch closes intraday but leaves swing its stop', async () => {
    const { clock, state, tick, trade } = await setup([SHORT, SWING]);
    tick('09:30:00', 54);
    tick('09:30:01', 1200, { symbol: 'NSE:LODHA' });
    expect(trade('LODHA').status).toBe('OPEN');
    state.kill = true;
    clock.advanceTo(at('09:31:00'));
    expect(trade().exitReason).toBe('KILL_SWITCH');
    expect(trade('LODHA').status).toBe('OPEN');
  });

  it('keeps to the intraday limits of risk.ts', async () => {
    const more = ['A', 'B'].map((symbol) => ({
      ...SHORT,
      symbol,
      industry: symbol,
    }));
    const { tick, trade } = await setup([SHORT, ...more]);
    tick('09:30:00', 54);
    tick('09:30:01', 54, { symbol: 'NSE:A' });
    tick('09:30:02', 54, { symbol: 'NSE:B' });
    expect(trade('A').status).toBe('OPEN');
    expect(trade('B').note).toContain('MAX_OPEN_POSITIONS');

    const wide = await setup([{ ...SHORT, stopPct: 3, targetPct: 6 }]);
    wide.tick('09:30:00', 54);
    expect(wide.trade().note).toContain('MAX_STOP_DISTANCE');

    const same = await setup([SHORT, { ...SHORT, symbol: 'A' }]);
    same.tick('09:30:00', 54);
    same.tick('09:30:01', 54, { symbol: 'NSE:A' });
    expect(same.trade('A').note).toContain('SECTOR_LIMIT');
  });

  it('takes fewer shares when the limits allow less, and says so', async () => {
    const { tick, trade } = await setup([
      { ...SHORT, plannedQuantity: 100_000 },
    ]);
    tick('09:30:00', 54);
    // 25% of the 2,00,000 used in tests, at 53.99.
    expect(trade().quantity).toBe(926);
    expect(trade().note).toContain('926 of 100000');
  });

  it('goes on after a restart and does not enter twice', async () => {
    const first = await setup();
    first.tick('09:30:00', 54);
    await first.desk.stop();
    const again = await setup([SHORT], {
      store: first.store,
      from: at('11:00:00'),
    });
    expect(again.watched).toHaveLength(1);
    expect(again.trade()).toMatchObject({ status: 'OPEN', entryPrice: 53.99 });
    again.tick('11:00:10', 55);
    expect(again.trade().exitReason).toBe('STOP');
    await again.desk.stop();
    const third = await setup([SHORT], {
      store: first.store,
      from: at('11:30:00'),
    });
    expect(third.watched).toEqual([]);
    third.tick('11:30:10', 54);
    expect(third.trade().status).toBe('CLOSED');
  });

  it('trades only the newest list when it was made again before the open', async () => {
    const first = await setup();
    await first.desk.stop();
    const other = { ...SHORT, symbol: 'SUZLON' };
    const store = first.store;
    const listed = jest.spyOn(store, 'chosen');
    const restart = async (picks: PlannedPick[], from: Date) => {
      listed.mockResolvedValue(picks);
      const h = await setup([], { store, from });
      await h.desk.stop();
      return h;
    };

    const second = await restart([other], at('08:55:00'));
    expect(second.watched.map((w) => w.instrument)).toEqual(['NSE:SUZLON']);
    expect(second.trade()).toMatchObject({
      status: 'SKIPPED',
      note: 'Not on the newest list for today',
    });

    // Chosen again, with another stop.
    const third = await restart([{ ...SHORT, stopPct: 1 }], at('09:05:00'));
    expect(third.trade()).toMatchObject({ status: 'WAITING', stopPct: 1 });
    expect(third.trade('SUZLON').status).toBe('SKIPPED');

    // Given up during the day: a restart does not bring it back.
    third.clock.advanceTo(at('10:00:00'));
    const late = await setup([], { store, from: at('10:30:00') });
    late.clock.advanceTo(at('10:30:05'));
    await late.desk.stop();
    const again = await restart([SHORT], at('10:31:00'));
    expect(again.trade().status).toBe('SKIPPED');
    expect(again.watched).toEqual([]);
  });

  it('gives up picks when started late, and ends what was not watched', async () => {
    const late = await setup([SHORT], { from: at('11:00:00') });
    late.clock.advanceTo(at('11:00:05'));
    expect(late.trade().status).toBe('SKIPPED');

    const first = await setup();
    first.tick('09:30:00', 54);
    await first.desk.stop();
    const next = await setup([SHORT], {
      store: first.store,
      from: at('08:50:00', NEXT),
    });
    await next.desk.stop();
    expect(next.watched).toEqual([]);
    expect(first.store.rows.get(`${DAY}:INOXWIND`)).toMatchObject({
      status: 'CLOSED',
      exitReason: 'NOT_WATCHED',
      closedOn: DAY,
    });
  });

  describe('a swing pick', () => {
    const LODHA = { symbol: 'NSE:LODHA' };
    const nextDay = async (splits: SwingAction[] = []) => {
      const first = await setup([SWING]);
      first.tick('09:30:00', 1200, LODHA);
      first.clock.advanceTo(at('15:20:00'));
      expect(first.trade('LODHA').status).toBe('OPEN');
      await first.desk.stop();
      first.store.splits = splits;
      return setup([SWING], {
        store: first.store,
        from: at('08:50:00', NEXT),
      });
    };

    it('is held overnight and sold at its stop on a later day', async () => {
      const day2 = await nextDay();
      expect(day2.watched.map((w) => w.instrument)).toEqual(['NSE:LODHA']);
      // Yesterday's price, repeated before the open, is not a price of today.
      day2.tick('09:00:00', 900, LODHA, NEXT);
      expect(day2.trade('LODHA').status).toBe('OPEN');
      day2.tick('09:15:01', 1100, LODHA, NEXT);
      expect(day2.trade('LODHA')).toMatchObject({
        exitReason: 'STOP',
        closedOn: NEXT,
      });
    });

    it('is adjusted for a split instead of being stopped out', async () => {
      const day2 = await nextDay([
        {
          symbol: 'LODHA',
          exDate: NEXT,
          purpose: 'FVSPLT FRM RS 10 TO RS 5',
          kind: 'RATIO',
          factor: 0.5,
        },
      ]);
      day2.tick('09:15:01', 601, LODHA, NEXT);
      expect(day2.trade('LODHA')).toMatchObject({
        status: 'OPEN',
        quantity: 46,
        entryPrice: 600.05,
      });
      day2.tick('09:15:02', 602, LODHA, NEXT);
      expect(day2.trade('LODHA').quantity).toBe(46);
    });

    it('is not sold on a jump nobody can explain', async () => {
      const day2 = await nextDay();
      day2.tick('09:15:01', 600, LODHA, NEXT);
      expect(day2.trade('LODHA')).toMatchObject({ status: 'OPEN' });
      expect(day2.trade('LODHA').note).toContain('split or bonus');
    });

    it('ends on its tenth session', async () => {
      const first = await setup([SWING]);
      first.tick('09:30:00', 1200, LODHA);
      const { exitBy } = first.trade('LODHA');
      expect(exitBy).toBe(lastSession(DAY, 10));
      await first.desk.stop();
      const last = await setup([], {
        store: first.store,
        from: at('08:50:00', exitBy),
      });
      last.tick('15:10:00', 1210, LODHA, exitBy);
      last.clock.advanceTo(at('15:15:00', exitBy));
      expect(last.trade('LODHA').exitReason).toBe('TIME');
    });
  });

  describe('news about a pick', () => {
    const news = (over: Partial<NewsScore> = {}): NewsScore => ({
      announcementId: 'n1',
      symbol: 'NSE:INOXWIND',
      category: 'ORDER_WIN',
      impact: 'HIGH',
      sentiment: 0.8,
      confidence: 0.9,
      keyFacts: [],
      summary: 'Large order won',
      publishedAt: at('10:29:00'),
      scoredAt: at('10:30:00'),
      ...over,
    });

    it('closes an open trade at the next price when the rule is on', async () => {
      const { desk, tick, trade } = await setup([SHORT], { newsExit: true });
      tick('09:30:00', 54);
      tick('10:29:00', 53.8);
      desk.onNews(news());
      expect(trade().status).toBe('OPEN');
      tick('10:30:01', 54.2);
      expect(trade()).toMatchObject({
        status: 'CLOSED',
        exitReason: 'NEWS',
        exitPrice: 54.21,
      });
    });

    it('only notes the result when the rule is off, once', async () => {
      const { desk, store, tick, trade } = await setup();
      tick('09:30:00', 54);
      const { stopPrice, targetPrice, quantity } = trade();
      desk.onNews(news());
      desk.onNews(news());
      tick('10:30:01', 54.2);
      tick('10:30:02', 53);
      expect(trade()).toMatchObject({
        status: 'OPEN',
        stopPrice,
        targetPrice,
        quantity,
        newsRule: { price: 54.21 },
      });
      expect(trade().newsRule?.netPnl).toBeLessThan(0);
      expect(trade().news).toHaveLength(1);
      await desk.stop();
      expect(store.rows.get(`${DAY}:INOXWIND`)?.newsRule?.price).toBe(54.21);
    });

    it.each([
      ['good for the trade', { sentiment: -0.9 }],
      ['mild', { sentiment: 0.4 }],
      ['of medium impact', { impact: 'MEDIUM' as const }],
      ['about another stock', { symbol: 'NSE:TCS' }],
    ])('does nothing on news %s', async (_, over) => {
      const { desk, tick, trade } = await setup([SHORT], { newsExit: true });
      tick('09:30:00', 54);
      desk.onNews(news(over));
      tick('10:30:01', 54.2);
      expect(trade().status).toBe('OPEN');
      expect(trade().newsRule).toBeUndefined();
    });

    it('gives up a waiting pick, or notes it when the rule is off', async () => {
      const early = news({ publishedAt: at('08:55:00') });
      const on = await setup([SHORT], { newsExit: true });
      on.desk.onNews(early);
      expect(on.trade()).toMatchObject({ status: 'SKIPPED' });
      expect(on.trade().note).toContain('Large order won');

      const off = await setup();
      off.desk.onNews(early);
      off.tick('09:30:00', 54);
      expect(off.trade().status).toBe('OPEN');
      expect(off.trade().newsRule?.price).toBeUndefined();
      expect(off.trade().newsRule).toBeDefined();
    });

    it('sells a held swing pick after the open on news of the night', async () => {
      const LODHA = { symbol: 'NSE:LODHA' };
      const first = await setup([SWING]);
      first.tick('09:30:00', 1200, LODHA);
      first.tick('15:29:00', 1210, LODHA);
      await first.desk.stop();
      const next = await setup([], {
        store: first.store,
        from: at('08:50:00', NEXT),
        newsExit: true,
      });
      expect(next.desk.newsGaps()).toEqual([
        { instrument: 'NSE:LODHA', since: at('15:19:00') },
      ]);
      next.desk.onNews(
        news({
          symbol: 'NSE:LODHA',
          sentiment: -0.8,
          publishedAt: at('19:00:00'),
        }),
      );
      next.tick('09:10:00', 1190, LODHA, NEXT);
      expect(next.trade('LODHA').status).toBe('OPEN');
      next.tick('09:15:01', 1190, LODHA, NEXT);
      expect(next.trade('LODHA')).toMatchObject({
        exitReason: 'NEWS',
        closedOn: NEXT,
      });
    });

    it('still acts after a restart between the news and the next price', async () => {
      const first = await setup();
      first.tick('09:30:00', 54);
      first.desk.onNews(news());
      await first.desk.stop();
      const again = await setup([SHORT], {
        store: first.store,
        from: at('10:40:00'),
        newsExit: true,
      });
      again.tick('10:40:01', 54.1);
      expect(again.trade().exitReason).toBe('NEWS');
    });
  });

  it('saves again when the database was away', async () => {
    const { clock, store, tick, desk } = await setup();
    store.failing = true;
    tick('09:30:00', 54);
    await new Promise((done) => setImmediate(done));
    store.failing = false;
    clock.advanceTo(at('09:30:10'));
    await desk.stop();
    expect(store.rows.get(`${DAY}:INOXWIND`)?.status).toBe('OPEN');
  });

  it('reads the collector events and ignores repeated ticks', async () => {
    const { desk } = await setup();
    const seen = jest.spyOn(desk, 'onTick');
    const ticks = new PickTicks(desk);
    ticks.handle({ type: 'status', status: 'connected' });
    ticks.handle(kiteTickEvent('09:30:00'));
    ticks.handle(kiteTickEvent('09:30:00'));
    ticks.handle(kiteTickEvent('09:30:01', { exchangeTimestamp: null }));
    expect(seen).toHaveBeenCalledTimes(1);
  });
});

describe('pick trades stay on paper', () => {
  it('have no way to reach a broker, Kite or an LLM', () => {
    const used = readdirSync(__dirname)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'))
      .flatMap((f) => [
        ...readFileSync(join(__dirname, f), 'utf8').matchAll(/from '([^']+)'/g),
      ])
      .map((m) => m[1]);
    expect(used.length).toBeGreaterThan(10);
    expect(
      used.filter((path) =>
        /\/execution\/|kiteconnect|kite-auth|kite-stream|\/news\/|\/bus/.test(
          path,
        ),
      ),
    ).toEqual([]);
  });

  it('are off by default and refused outside paper mode', () => {
    const env = { DATABASE_URL: 'postgres://localhost/aegis' };
    expect(loadTradingEnv(env).picksTrading).toBe(false);
    expect(loadTradingEnv(env).picksNewsExit).toBe(false);
    expect(
      loadTradingEnv({ ...env, PICKS_NEWS_EXIT: 'on' }).picksNewsExit,
    ).toBe(true);
    expect(loadTradingEnv({ ...env, PICKS_TRADING: 'on' }).picksTrading).toBe(
      true,
    );
    expect(() =>
      loadTradingEnv({
        ...env,
        PICKS_TRADING: 'on',
        TRADING_MODE: 'live',
        CONFIRM_LIVE: 'yes',
      }),
    ).toThrow('PICKS_TRADING');
  });
});
