import { InProcessBus } from '../bus/inProcessBus';
import { SimClock } from '../clock/simClock';
import { istTime } from '../../test/factories/risk';
import { announcement, llmJson } from '../../test/factories/news';
import { MemoryScoreStore } from '../../test/mocks/memoryScoreStore';
import { RecordingLogger } from '../../test/mocks/memoryEventStore';
import type { Announcement } from '../types/news';
import { NewsBook } from './effectiveScore';
import { NewsService } from './newsService';
import type { LlmClient } from './ports';
import { NewsScorer } from './scorer';
import { SymbolMapper } from './symbolMapper';

function setup(at = '10:00:00') {
  const clock = new SimClock(istTime(at));
  const logger = new RecordingLogger();
  const hub = new InProcessBus(clock, 'paper', logger);
  const store = new MemoryScoreStore();
  const book = new NewsBook();
  const state = {
    feed: [] as Announcement[],
    failFetch: false,
    llmCalls: 0,
    llmFails: false,
  };
  const client: LlmClient = {
    complete: async () => {
      state.llmCalls += 1;
      if (state.llmFails) throw new Error('llm down');
      return llmJson();
    },
  };
  const scored: string[] = [];
  const alerts: string[] = [];
  const mapper = new SymbolMapper(['NSE:TCS']);
  hub.forModule('risk-manager').on('news.scored', (e) => {
    scored.push(e.payload.announcementId);
  });
  const service = new NewsService({
    clock,
    bus: hub.forModule('news'),
    source: {
      fetch: async () => {
        if (state.failFetch) throw new Error('nse down');
        return state.feed;
      },
    },
    scorer: new NewsScorer(client, clock, logger),
    store,
    mapper,
    book,
    logger,
    alert: (level, message) => alerts.push(`${level}: ${message}`),
  });
  return { clock, service, store, book, state, scored, alerts, mapper, logger };
}

describe('NewsService', () => {
  it('scores a new announcement once: book, store and news.scored', async () => {
    const t = setup();
    t.state.feed = [announcement()];

    await t.service.poll();
    await t.service.poll();

    expect(t.scored).toEqual(['ann-1']);
    expect(t.store.saved).toHaveLength(1);
    expect(t.state.llmCalls).toBe(1);
    expect(
      t.book.effectiveScore('NSE:TCS', istTime('10:00:00')),
    ).toBeGreaterThan(0);
  });

  it('skips routine filings and unwatched symbols without calling the LLM', async () => {
    const t = setup();
    t.state.feed = [
      announcement({ id: 'a', subject: 'Trading Window closure' }),
      announcement({ id: 'b', symbol: 'WIPRO' }),
    ];

    await t.service.poll();

    expect(t.state.llmCalls).toBe(0);
    expect(t.scored).toEqual([]);
  });

  it('an LLM outage yields a neutral score and the loop carries on', async () => {
    const t = setup();
    t.state.llmFails = true;
    t.state.feed = [announcement()];

    await t.service.poll();

    expect(t.store.saved[0].score).toMatchObject({
      confidence: 0,
      impact: 'LOW',
    });
    expect(t.book.effectiveScore('NSE:TCS', istTime('10:00:00'))).toBe(0);
  });

  it('survives a failing feed and a failing store', async () => {
    const t = setup();
    t.state.failFetch = true;
    await expect(t.service.poll()).resolves.toBeUndefined();

    t.state.failFetch = false;
    t.store.failSave = true;
    t.state.feed = [announcement()];
    await t.service.poll();

    expect(t.scored).toEqual(['ann-1']);
  });

  it('reports the feed down after 3 failed polls in a row, once, and its recovery', async () => {
    const t = setup();
    t.state.failFetch = true;
    await t.service.poll();
    await t.service.poll();
    expect(t.alerts).toEqual([]);
    expect(t.service.outageSince).toBeUndefined();

    await t.service.poll();
    await t.service.poll();
    expect(t.alerts).toHaveLength(1);
    expect(t.alerts[0]).toMatch(
      /^error: News feed down: 3 polls failed in a row \(nse down\)/,
    );
    expect(t.alerts[0]).toContain('cannot block anything');
    expect(t.service.outageSince).toEqual(t.clock.now());

    t.state.failFetch = false;
    await t.service.poll();
    expect(t.alerts[1]).toBe('warn: News feed recovered after 4 failed polls');
    expect(t.service.outageSince).toBeUndefined();
  });

  it('a single failure between successes raises no alert', async () => {
    const t = setup();
    for (const fail of [true, false, true, true, false]) {
      t.state.failFetch = fail;
      await t.service.poll();
    }
    expect(t.alerts).toEqual([]);
  });

  it('maps an announcement without a symbol by company name (NSE RSS)', async () => {
    const t = setup();
    t.mapper.add(['NSE:HAL'], { 'NSE:HAL': 'Hindustan Aeronautics Limited' });
    t.state.feed = [
      {
        ...announcement(),
        id: 'rss-1',
        symbol: '',
        companyName: 'Hindustan Aeronautics Ltd.',
      },
    ];
    await t.service.poll();
    expect(t.scored).toEqual(['rss-1']);
    expect(t.book.effectiveScore('NSE:HAL', t.clock.now())).not.toBe(0);
  });

  it('does not poll outside 08:30-15:30', async () => {
    const t = setup('07:00:00');
    t.state.feed = [announcement()];

    await t.service.poll();

    expect(t.state.llmCalls).toBe(0);
  });

  it("start restores today's processed ids so a restart does not rescore", async () => {
    const t = setup();
    t.state.feed = [announcement()];
    await t.service.poll();
    const restarted = setup();
    restarted.store.saved.push(...t.store.saved);
    restarted.state.feed = [announcement()];

    await restarted.service.start();
    await restarted.service.poll();
    restarted.service.stop();

    expect(restarted.state.llmCalls).toBe(0);
    expect(
      restarted.book.effectiveScore('NSE:TCS', istTime('10:00:00')),
    ).toBeGreaterThan(0);
  });
});
