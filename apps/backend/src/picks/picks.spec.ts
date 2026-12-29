import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { picksConfig, type PicksConfig } from '../config/picks';
import { riskConfig } from '../config/risk';
import type { LlmClient, LlmRequest } from '../news/ports';
import type { DayBars } from '../swing/history';
import { sessionsEndingAt } from '../swing/calendar';
import type { SwingBar } from '../swing/types';
import { choose, profitOf, type Prepared } from './choose';
import { featureRows, rankToUnit } from './features';
import { missingFundamentals } from './fundamentals';
import { dot, Ridge } from './model';
import { bestMove, playOut, stopPctOf } from './outcome';
import type { OpenPick, PicksStore } from './ports';
import { Predictor } from './predict';
import { averageTrueRange, buildPriceBook, trainingPool } from './prices';
import { formatRun } from './report';
import { PicksService, shortlist, type PicksDeps } from './service';
import type { PickResult, PicksRun, Prediction, ShareHistory } from './types';
import { parseFoList, parseIndexList } from './universe';
import { summarizeWalk, walkForward } from './walkForward';

const LAST = '2026-12-24';
const NEXT = '2026-12-28';
const NAMES = Array.from({ length: 24 }, (_, i) => `S${i + 10}`);
const COMPANIES = NAMES.map((symbol, i) => ({
  symbol,
  name: `${symbol} Limited`,
  industry: `Industry ${i % 6}`,
}));

/** Small, fast settings; the rules themselves are unchanged. */
const cfg = {
  ...picksConfig,
  trainingPool: { ...picksConfig.trainingPool, size: 20 },
  model: { ...picksConfig.model, trainSessions: 40, minTrainSessions: 30 },
} as unknown as PicksConfig;

/** Repeatable noise in place of Math.random. */
function noise(seed: number): () => number {
  let x = seed;
  return () => {
    x = (x * 1_103_515_245 + 12_345) % 2_147_483_648;
    return x / 2_147_483_648 - 0.5;
  };
}

function market(sessions = 320, to = LAST): DayBars[] {
  const next = noise(7);
  const price = new Map([...NAMES, 'NIFTYBEES'].map((s, i) => [s, 100 + i]));
  return sessionsEndingAt(to, sessions).map((date) => ({
    date,
    bars: [...price].map(([symbol, before], i): SwingBar => {
      const open = before * (1 + next() * 0.01);
      const close = open * (1 + next() * 0.04);
      price.set(symbol, close);
      return {
        symbol,
        open,
        close,
        high: Math.max(open, close) * (1 + (next() + 0.5) * 0.01),
        low: Math.min(open, close) * (1 - (next() + 0.5) * 0.01),
        turnover: 1e7 * (i + 1) * (1.5 + next()),
      };
    }),
  }));
}

const DAYS = market();
const INDUSTRY = new Map(COMPANIES.map((c) => [c.symbol, c.industry]));
const bookOf = (days: DayBars[]) =>
  buildPriceBook(days, [], [], new Set(['NIFTYBEES']), INDUSTRY);
const series = (rows: [number, number, number, number][]) => ({
  open: Float64Array.from(rows, (r) => r[0]),
  high: Float64Array.from(rows, (r) => r[1]),
  low: Float64Array.from(rows, (r) => r[2]),
  close: Float64Array.from(rows, (r) => r[3]),
});

describe('price book', () => {
  it('adjusts whole candles for a split', () => {
    const days = market(30).map((d, i) => ({
      ...d,
      bars: d.bars.map((b) =>
        b.symbol === 'S10' && i >= 20
          ? {
              ...b,
              open: b.open / 2,
              high: b.high / 2,
              low: b.low / 2,
              close: b.close / 2,
            }
          : b,
      ),
    }));
    const action = {
      symbol: 'S10',
      exDate: days[20].date,
      purpose: 'BONUS 1:1',
      kind: 'RATIO' as const,
      factor: 0.5,
    };
    const book = buildPriceBook(days, [action], [], new Set(), INDUSTRY);
    const share = book.shares.find((s) => s.symbol === 'S10') as ShareHistory;
    const raw = days[5].bars.find((b) => b.symbol === 'S10') as SwingBar;
    expect(share.open[5]).toBeCloseTo(raw.open / 2);
    expect(share.high[5]).toBeCloseTo(raw.high / 2);
    // No false jump in the daily range at the split.
    expect(share.atr[21] / share.close[21]).toBeLessThan(0.05);
  });

  it('keeps ETFs and new listings out of the training pool', () => {
    const book = bookOf(DAYS);
    const pool = trainingPool(book, 300, cfg.trainingPool);
    expect(pool).toHaveLength(20);
    expect(pool.map((s) => s.symbol)).not.toContain('NIFTYBEES');
    expect(trainingPool(book, 200, cfg.trainingPool)).toEqual([]);
  });

  it('measures the average range across gaps', () => {
    const s = series([
      [10, 11, 9, 10],
      [12, 13, 12, 12],
      [12, 13, 11, 12],
    ]);
    expect(averageTrueRange(s.high, s.low, s.close, 2)[2]).toBeCloseTo(2.5);
  });
});

describe('prediction', () => {
  it('ranks to -1..+1 and gives equal values the same rank', () => {
    expect(rankToUnit([3, 1, 2])).toEqual([1, -1, 0]);
    expect(rankToUnit([5, 5, 5])).toEqual([0, 0, 0]);
    expect(rankToUnit([7])).toEqual([0]);
  });

  it('ridge finds the weights of a clean relation', () => {
    const next = noise(3);
    const ridge = new Ridge(2);
    for (let i = 0; i < 500; i += 1) {
      const x = Float64Array.of(next(), next());
      ridge.add(x, 2 * x[0] - x[1]);
    }
    const w = ridge.solve(1e-9);
    expect(w[0]).toBeCloseTo(2, 4);
    expect(dot(w, Float64Array.of(1, 1))).toBeCloseTo(1, 4);
  });

  it('never looks at later days', () => {
    const at = 300;
    const changed = DAYS.map((d, i) =>
      i <= at
        ? d
        : {
            ...d,
            bars: d.bars.map((b) => ({
              ...b,
              open: b.open * 3,
              high: b.high * 9,
              low: b.low / 5,
              close: b.close * 2,
              turnover: 1,
            })),
          },
    );
    for (const kind of ['INTRADAY', 'SWING'] as const) {
      const [a, b] = [DAYS, changed].map((days) => {
        const book = bookOf(days);
        const predictor = new Predictor(book, cfg);
        const trained = predictor.train(kind, at);
        return predictor.predict(trained, book.shares, at);
      });
      expect(a.length).toBeGreaterThan(0);
      expect(b).toEqual(a);
    }
  });

  it('refuses to learn from too few days', () => {
    const book = bookOf(DAYS.slice(0, 270));
    expect(() => new Predictor(book, cfg).train('INTRADAY', 269)).toThrow(
      'past sessions to learn from',
    );
  });

  it('only buys for swing, and skips shares without enough history', () => {
    const book = bookOf(DAYS);
    const predictor = new Predictor(book, cfg);
    const at = book.dates.length - 1;
    const swing = predictor.predict(
      predictor.train('SWING', at),
      book.shares,
      at,
    );
    expect(swing.every((p) => p.side === 'BUY')).toBe(true);
    expect(featureRows(book, book.shares, 100)).toEqual([]);
  });
});

describe('what happened to a pick', () => {
  const day = (o: number, h: number, l: number, c: number) =>
    series([
      [1, 1, 1, 1],
      [o, h, l, c],
    ]);

  it('target, stop, both on one day, or neither', () => {
    const play = (s: ReturnType<typeof day>, side: 'BUY' | 'SELL' = 'BUY') =>
      playOut(s, 0, side, 1, 2, 1);
    expect(play(day(100, 102, 99.5, 101))).toMatchObject({
      outcome: 'TARGET',
      movePct: 2,
    });
    expect(play(day(100, 101, 99, 101))).toMatchObject({
      outcome: 'STOP',
      movePct: -1,
    });
    expect(play(day(100, 103, 98, 103))?.outcome).toBe('STOP');
    expect(play(day(100, 101, 99.5, 100.5))).toMatchObject({
      outcome: 'TIME',
      movePct: 0.5,
    });
    expect(play(day(100, 100.5, 98, 99), 'SELL')?.outcome).toBe('TARGET');
  });

  it('fills at the open when it gaps through the stop', () => {
    const s = series([
      [1, 1, 1, 1],
      [100, 101, 99.5, 100],
      [95, 96, 94, 95],
    ]);
    expect(playOut(s, 0, 'BUY', 2, 5, 2)).toEqual({
      outcome: 'STOP',
      movePct: -5,
      sessions: 2,
    });
  });

  it('waits until every day is known', () => {
    const s = day(100, 101, 99.5, 100);
    expect(playOut(s, 0, 'BUY', 5, 5, 2)).toBeUndefined();
    expect(playOut(s, 1, 'BUY', 5, 5, 1)).toBeUndefined();
    expect(bestMove(s, 0, 'BUY', 2)).toBeUndefined();
    expect(bestMove(s, 0, 'SELL', 1)).toBeCloseTo(0.5);
  });

  it("keeps an intraday stop inside risk.ts's limits", () => {
    const { intraday } = picksConfig;
    expect(stopPctOf(0.1, 100, intraday)).toBe(0.75);
    expect(stopPctOf(9, 100, intraday)).toBe(1.5);
    expect(intraday.maxStopPct / 100).toBeLessThanOrEqual(
      riskConfig.maxStopDistancePct,
    );
    expect(Math.min(...picksConfig.targetMultiples)).toBeGreaterThanOrEqual(
      riskConfig.minRewardRisk,
    );
  });
});

const record = {
  multiple: 2,
  count: 100,
  targetRate: 0.2,
  stopRate: 0.4,
  meanNetPct: -0.1,
  likelyAtr: 0.5,
};
const stock = (symbol: string, more: Partial<Prepared> = {}): Prepared => ({
  symbol,
  company: symbol,
  industry: symbol,
  kind: 'INTRADAY',
  side: 'BUY',
  close: 500,
  atrPct: 2,
  predictedPct: 0.2,
  predictedNetPct: -0.05,
  stopPct: 1,
  targetPct: 2,
  likelyPct: 1,
  record,
  drivers: [],
  reason: 'because',
  news: [],
  ...more,
});

describe('budget and choice', () => {
  const choices = (list: Prepared[]) =>
    choose(list, NEXT).map((p) => [p.symbol, p.choice, p.choiceReason]);

  it('gives each chosen stock an equal part and counts all costs', () => {
    const [a] = choose([stock('A')], NEXT);
    // Rs 33,333 at 500 = 66 shares; 66 x 10 = 660 less about 86.
    expect(a).toMatchObject({ quantity: 66, targetPrice: 510, stopPrice: 495 });
    expect(a.profitAtTarget).toBeGreaterThan(570);
    expect(a.profitAtTarget).toBeLessThan(580);
    expect(a.lossAtStop).toBeGreaterThan(330 + 80);
  });

  it('puts the target of a short below the price', () => {
    const [a] = choose([stock('A', { side: 'SELL' })], NEXT);
    expect(a).toMatchObject({ targetPrice: 490, stopPrice: 505 });
    expect(a.profitAtTarget).toBeGreaterThan(570);
  });

  it('uses delivery charges for swing', () => {
    const p = { side: 'BUY' as const, close: 500 };
    expect(profitOf({ ...p, kind: 'SWING' }, 66, 10, NEXT)).toBeLessThan(
      profitOf({ ...p, kind: 'INTRADAY' }, 66, 10, NEXT),
    );
    expect(profitOf({ ...p, kind: 'SWING' }, 0, 10, NEXT)).toBe(0);
  });

  it('never risks more than risk.ts allows on one trade', () => {
    const [a] = choose([stock('A', { stopPct: 20, targetPct: 40 })], NEXT);
    expect(a.quantity * (a.close - a.stopPrice)).toBeLessThanOrEqual(
      riskConfig.capital * riskConfig.riskPerTradePct,
    );
    expect(a.quantity).toBe(20);
  });

  it('takes two intraday and one swing, the rest wait', () => {
    expect(
      choices([
        stock('A'),
        stock('B'),
        stock('C'),
        stock('D', { kind: 'SWING' }),
        stock('E', { kind: 'SWING' }),
      ]).map(([, c]) => c),
    ).toEqual(['PICK', 'PICK', 'RESERVE', 'PICK', 'RESERVE']);
  });

  it('says why a stock is not chosen', () => {
    const ai = {
      targetPrice: 505,
      confidence: 0.5,
      suits: 'INTRADAY' as const,
      reason: '',
      risk: '',
    };
    const weak = { score: 25, note: null, facts: [] };
    expect(
      choices([
        stock('DEAR', { close: 40_000 }),
        stock('SMALL', { targetPct: 0.9 }),
        stock('QUIET', { likelyPct: 0.1 }),
        stock('AVOID', { ai: { ...ai, verdict: 'AVOID' } }),
        stock('WEAK', { kind: 'SWING', fundamentals: weak }),
        stock('OK', { industry: 'X', fundamentals: weak }),
        stock('TWIN', { industry: 'X' }),
        stock('NEXT', { ai: { ...ai, verdict: 'CAUTION' } }),
      ]),
    ).toEqual([
      ['DEAR', 'REJECTED', expect.stringContaining('one share costs')],
      ['SMALL', 'REJECTED', 'profit at the target is under ₹240'],
      ['QUIET', 'REJECTED', 'the likely move does not cover the charges'],
      ['AVOID', 'REJECTED', 'the AI advises against it'],
      ['WEAK', 'REJECTED', 'weak fundamentals (25 of 100)'],
      ['OK', 'PICK', undefined],
      ['TWIN', 'RESERVE', 'X is already chosen'],
      ['NEXT', 'PICK', undefined],
    ]);
  });

  it('labels a stock by the ranking in which it stands higher', () => {
    const p = (symbol: string, kind: 'INTRADAY' | 'SWING', net: number) =>
      stock(symbol, { kind, predictedNetPct: net }) as Prediction;
    const list = shortlist(
      [
        [p('A', 'INTRADAY', 3), p('B', 'INTRADAY', 2), p('C', 'INTRADAY', 1)],
        [p('C', 'SWING', 9), p('A', 'SWING', 8), p('D', 'SWING', 7)],
      ],
      { INTRADAY: 5, SWING: 1 } as unknown as PicksConfig['listed'],
    );
    expect(list.map((x) => [x.symbol, x.kind])).toEqual([
      ['A', 'INTRADAY'],
      ['B', 'INTRADAY'],
      ['C', 'SWING'],
    ]);
  });
});

describe('NSE lists', () => {
  it('reads quoted names in the index list', () => {
    expect(
      parseIndexList(
        'Company Name,Industry,Symbol,Series,ISIN Code\n"A, B Ltd.",Power,AB,EQ,INE1\n',
      ),
    ).toEqual([{ name: 'A, B Ltd.', industry: 'Power', symbol: 'AB' }]);
    expect(() => parseIndexList('<html>')).toThrow('unexpected columns');
  });

  it('takes the stocks of the F&O file, not the indices', () => {
    const file = [
      'UNDERLYING ,SYMBOL ,DEC-26',
      'NIFTY 50 ,NIFTY ,65',
      'Derivatives on Individual Securities,Symbol ,DEC-26',
      'M&M ,M&M ,200',
      'TCS ,TCS ,175',
    ].join('\n');
    const rules = { ...picksConfig.universe, minFoStocks: 2 };
    expect(parseFoList(file, rules as typeof picksConfig.universe)).toEqual([
      'M&M',
      'TCS',
    ]);
    expect(() => parseFoList(file)).toThrow('unexpected content');
  });
});

describe('PicksService', () => {
  class MemoryStore implements PicksStore {
    runs: PicksRun[] = [];
    open: OpenPick[] = [];
    results: PickResult[] = [];
    async save(run: PicksRun) {
      this.runs.push(run);
    }
    async openPicks() {
      return this.open;
    }
    async saveResults(results: readonly PickResult[]) {
      this.results.push(...results);
    }
  }
  const setup = (over: Partial<PicksDeps> = {}, now = `${LAST}T18:30`) => {
    const store = new MemoryStore();
    const service = new PicksService({
      clock: { now: () => new Date(`${now}:00+05:30`) } as PicksDeps['clock'],
      prices: {
        download: async () => LAST,
        history: async () => ({ days: DAYS, etfs: new Set(['NIFTYBEES']) }),
        actions: async (from) =>
          from === NEXT
            ? [{ symbol: 'S12', exDate: NEXT, purpose: '', kind: 'SPLIT' }]
            : [],
        renames: async () => [],
        surveillance: async () => new Set(['S11']),
      },
      inputs: {
        foList: async () => NAMES,
        announcements: async () => [],
      },
      store,
      nifty100: COMPANIES.slice(0, 12),
      companies: COMPANIES,
      config: cfg,
      ...over,
    });
    return { service, store };
  };

  it('saves a list for the next session without blocked stocks', async () => {
    const { service, store } = setup();
    const { run, saved } = await service.run({ save: true });
    expect(saved).toBe(true);
    expect(store.runs).toEqual([run]);
    expect(run).toMatchObject({ signalDate: LAST, tradeDate: NEXT });
    expect(run.picks.map((p) => p.place)).toEqual(
      run.picks.map((_, i) => i + 1),
    );
    const symbols = run.picks.map((p) => p.symbol);
    expect(new Set(symbols).size).toBe(symbols.length);
    expect(symbols).not.toContain('S11');
    expect(symbols).not.toContain('S12');
    expect(run.notes.join()).toContain('S11, S12');
    expect(formatRun(run)).toContain(`Picks for ${NEXT}`);
  });

  it('gives the same list when it runs again', async () => {
    const [a, b] = await Promise.all(
      [setup(), setup()].map(({ service }) => service.run({ save: false })),
    );
    expect(b.run).toEqual(a.run);
  });

  it('does not save after the session has opened, or when only shown', async () => {
    const open = setup({}, `${NEXT}T09:15`);
    expect((await open.service.run({ save: true })).saved).toBe(false);
    expect(open.store.runs).toEqual([]);
    const before = setup({}, `${NEXT}T09:14`);
    expect((await before.service.run({ save: true })).saved).toBe(true);
    const shown = setup();
    expect((await shown.service.run({ save: false })).saved).toBe(false);
  });

  it('goes on without the F&O list, news, fundamentals or AI', async () => {
    const fail = async () => {
      throw new Error('down');
    };
    const { service } = setup({
      inputs: { foList: fail, announcements: fail, fundamentals: fail },
      ai: { complete: fail },
    });
    const { run } = await service.run({ save: false });
    expect(run.picks.length).toBeGreaterThan(0);
    expect(run.poolSize).toBe(10);
    const notes = run.notes.join('\n');
    for (const text of ['Nifty 100', 'No news', 'No fundamentals', 'No AI']) {
      expect(notes).toContain(text);
    }
  });

  it('with onlyComplete, saves no list for which news or the AI failed', async () => {
    const fail = async () => {
      throw new Error('down');
    };
    const none = setup({
      inputs: { foList: async () => NAMES, announcements: fail },
      ai: { complete: fail },
    });
    const kept = await none.service.run({ save: true, onlyComplete: true });
    expect(kept).toMatchObject({ saved: false, missing: ['news', 'AI view'] });
    expect(none.store.runs).toEqual([]);
    expect((await none.service.run({ save: true })).saved).toBe(true);

    // Without an API key there is no AI to wait for.
    const noKey = await setup().service.run({ save: true, onlyComplete: true });
    expect(noKey).toMatchObject({ saved: true, missing: [] });
  });

  it('says which stocks were refused by the rate limit', async () => {
    const { service } = setup({
      inputs: {
        foList: async () => NAMES,
        announcements: async () => [],
        fundamentals: async () => missingFundamentals('RATE_LIMITED'),
      },
    });
    const { run } = await service.run({ save: false });
    expect(run.notes.join()).toContain('rate limit reached');
    expect(run.notes.join()).not.toContain('Not available');
    expect(formatRun(run)).toContain('Fundamentals: Not fetched: DalalOS rate');
  });

  it('stops when the ASM/GSM list is missing', async () => {
    const { service } = setup();
    const deps = (service as unknown as { deps: PicksDeps }).deps;
    deps.prices.surveillance = async () => {
      throw new Error('no list');
    };
    await expect(service.run({ save: true })).rejects.toThrow('no list');
  });

  it('gives the AI news by company name and uses its answer', async () => {
    const plain = (await setup().service.run({ save: false })).run.picks;
    const first = plain[0];
    const wrongWay = first.side === 'BUY' ? 0.9 : 1.1;
    let asked: LlmRequest | undefined;
    const ai: LlmClient = {
      complete: async (request) => {
        asked = request;
        const view = {
          verdict: 'AGREE',
          confidence: 0.4,
          suits: 'SWING',
          reason: 'r',
          risk: 'k',
        };
        return JSON.stringify({
          stocks: [
            {
              ...view,
              symbol: first.symbol,
              targetPrice: first.close * wrongWay,
            },
            { ...view, symbol: 'UNKNOWN', targetPrice: 1 },
          ],
        });
      },
    };
    const item = (subject: string, day: string) => ({
      id: subject,
      exchange: 'NSE' as const,
      symbol: '',
      companyName: `${first.symbol} Ltd.`,
      subject,
      publishedAt: new Date(`${day}T17:00:00+05:30`),
    });
    const { service } = setup({
      ai,
      inputs: {
        foList: async () => NAMES,
        announcements: async () => [
          item('Order win', LAST),
          item('Trading Window', LAST),
          item('Old news', '2026-12-10'),
        ],
      },
    });
    const { run } = await service.run({ save: false });
    const pick = run.picks[0];
    expect(pick.news.map((n) => n.subject)).toEqual(['Order win']);
    expect(asked?.user).toContain('Order win');
    expect(asked?.temperature).toBeUndefined();
    // A target on the losing side counts as advice against the pick.
    expect(pick.ai?.verdict).toBe('AVOID');
    expect(pick.choice).toBe('REJECTED');
  });

  it('records what happened to earlier picks, once it is known', async () => {
    const { service, store } = setup();
    const signalDate = DAYS[DAYS.length - 3].date;
    const tradeDate = DAYS[DAYS.length - 2].date;
    const pick = {
      signalDate,
      tradeDate,
      symbol: 'S15',
      side: 'BUY' as const,
      stopPct: 50,
      targetPct: 50,
    };
    store.open = [
      { ...pick, kind: 'INTRADAY' },
      { ...pick, kind: 'SWING' },
    ];
    await service.run({ save: true });
    const bar = DAYS[DAYS.length - 2].bars.find(
      (b) => b.symbol === 'S15',
    ) as SwingBar;
    expect(store.results).toHaveLength(1);
    expect(store.results[0]).toMatchObject({
      outcome: 'TIME',
      exitDate: tradeDate,
      entryPrice: bar.open,
    });
    expect(store.results[0].movePct).toBeCloseTo(
      (bar.close / bar.open - 1) * 100,
    );
  });
});

describe('test over past days', () => {
  it('finds nothing in random prices beyond the average stock', () => {
    const { picks, sessions } = walkForward(
      bookOf(DAYS),
      'INTRADAY',
      DAYS[290].date,
      5,
      cfg,
    );
    expect(sessions).toBe(29);
    expect(picks).toHaveLength(29 * 5);
    const s = summarizeWalk(picks, 1);
    expect(Math.abs(s.overPoolT)).toBeLessThan(3);
    expect(s.picks).toBe(145);
  });
});

describe('picks stay apart from trading', () => {
  const src = join(__dirname, '..');
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)],
    );
  const read = (path: string) => readFileSync(path, 'utf8');

  it('no trading code uses the picks or their settings', () => {
    const users = files(src)
      .filter((f) => !f.startsWith(__dirname) && !f.endsWith('.spec.ts'))
      .filter((f) =>
        /from '[^']*(\/picks\/|config\/picks)|daily_pick/.test(
          // Only fetches NSE's filings; knows nothing about picks.
          read(f).replace("from '../picks/filings'", ''),
        ),
      );
    // The paper trades of the picks have an account of their own.
    expect(
      users.filter((f) => !f.startsWith(join(src, 'pick-trades'))),
    ).toEqual([join(src, 'app.module.ts')]);
  });

  it('picks use no broker, Kite, risk manager or bus', () => {
    const used = files(__dirname)
      .filter((f) => !f.endsWith('.spec.ts'))
      .flatMap((f) => [...read(f).matchAll(/from '([^']+)'/g)])
      .map((m) => m[1]);
    expect(
      used.filter((path) =>
        /execution|kite|risk-manager|\/bus|orchestrator|signal-engine|market-data/.test(
          path,
        ),
      ),
    ).toEqual([]);
  });
});
