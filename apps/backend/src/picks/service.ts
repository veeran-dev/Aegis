import type { Clock } from '../clock/clock';
import { istDate, istMinutesOfDay, parseHhmm } from '../clock/ist';
import { picksConfig, type PicksConfig } from '../config/picks';
import { isRoutine } from '../news/routineFilter';
import type { LlmClient } from '../news/ports';
import { SymbolMapper } from '../news/symbolMapper';
import { describeError } from '../shared/describeError';
import { nextSession } from '../swing/calendar';
import { askAi } from './ai';
import { choose, type Prepared } from './choose';
import { reasonFor } from './explain';
import { MISSING_NOTES, missingFundamentals } from './fundamentals';
import { bestMove, playOut } from './outcome';
import type { PicksInputs, PicksStore, PriceSource } from './ports';
import { Predictor } from './predict';
import { buildPriceBook } from './prices';
import {
  PICK_KINDS,
  type MarketView,
  type NewsItem,
  type PickResult,
  type PicksRun,
  type Prediction,
  type PriceBook,
  type ShareHistory,
} from './types';
import type { Company } from './universe';

export interface PicksDeps {
  clock: Clock;
  prices: PriceSource;
  inputs: PicksInputs;
  store: PicksStore;
  /** Nifty 100, always in the pool. */
  nifty100: readonly Company[];
  /** Names and industries, Nifty 500. */
  companies: readonly Company[];
  /** Undefined when no API key is set: the list is made without the AI. */
  ai?: LlmClient;
  config?: PicksConfig;
  progress?: (text: string) => void;
}

/** Parts a list was made without, although they are switched on. */
export type MissingPart = 'news' | 'AI view';

const HOUR_MS = 3_600_000;

/** Makes the list for the next session and records how earlier lists did. */
export class PicksService {
  private readonly cfg: PicksConfig;

  constructor(private readonly deps: PicksDeps) {
    this.cfg = deps.config ?? picksConfig;
  }

  /**
   * `save: false` shows the list without recording anything. `onlyComplete`
   * does not save a list for which the news or the AI failed.
   */
  async run(options: { save: boolean; onlyComplete?: boolean }): Promise<{
    run: PicksRun;
    settled: PickResult[];
    saved: boolean;
    missing: MissingPart[];
  }> {
    const { prices, store, clock } = this.deps;
    const signalDate = await prices.download();
    const tradeDate = nextSession(signalDate);
    this.say(`Prices are complete up to ${signalDate}. Learning from them...`);
    const { days, etfs } = await prices.history(
      signalDate,
      this.cfg.historySessions,
    );
    const first = days[0]?.date ?? signalDate;
    const book = buildPriceBook(
      days,
      await prices.actions(first, signalDate),
      await prices.renames(),
      etfs,
      new Map(this.deps.companies.map((c) => [c.symbol, c.industry])),
      this.cfg.model,
    );
    const settled = options.save ? await this.settle(book) : [];
    const missing: MissingPart[] = [];
    const run = await this.make(book, signalDate, tradeDate, missing);
    // Checked last: the AI and the downloads take time.
    const saved =
      options.save &&
      !(options.onlyComplete && missing.length) &&
      !this.started(clock.now(), tradeDate);
    if (saved) await store.save(run, this.cfg);
    return { run, settled, saved, missing };
  }

  /** A list changed after the open could use what the day already showed. */
  private started(now: Date, tradeDate: string): boolean {
    const today = istDate(now);
    return (
      today > tradeDate ||
      (today === tradeDate &&
        istMinutesOfDay(now) >= parseHhmm(this.cfg.sessionOpen))
    );
  }

  private async make(
    book: PriceBook,
    signalDate: string,
    tradeDate: string,
    missing: MissingPart[],
  ): Promise<PicksRun> {
    const notes: string[] = [];
    const at = book.dates.length - 1;
    const pool = await this.pool(book, tradeDate, signalDate, notes);
    const predictor = new Predictor(book, this.cfg);
    const ranked: Prediction[][] = [];
    const models = PICK_KINDS.map((kind) => {
      const trained = predictor.train(kind, at);
      ranked.push(predictor.predict(trained, pool, at));
      const { rows, record } = trained;
      return { kind, rows, record };
    });
    const listed = shortlist(ranked, this.cfg.listed);
    const market = marketView(book, pool, at);
    const prepared = await this.prepare(listed, market, notes, missing);
    if (this.deps.ai) {
      this.say('Asking the AI about the list...');
      try {
        const views = await askAi(
          this.deps.ai,
          prepared,
          market,
          tradeDate,
          this.cfg.ai,
        );
        for (const p of prepared) p.ai = views.get(p.symbol);
      } catch (error) {
        missing.push('AI view');
        notes.push(`No AI view: ${describeError(error)}`);
      }
    } else notes.push('No AI view: ANTHROPIC_API_KEY is not set');
    return {
      signalDate,
      tradeDate,
      market,
      budget: this.cfg.choice.budget,
      poolSize: pool.length,
      models,
      notes,
      picks: choose(prepared, tradeDate, this.cfg.choice),
    };
  }

  /** Nifty 100 and F&O stocks that may be traded in the next session. */
  private async pool(
    book: PriceBook,
    tradeDate: string,
    signalDate: string,
    notes: string[],
  ): Promise<ShareHistory[]> {
    const { nifty100, inputs, prices } = this.deps;
    const wanted = new Set(nifty100.map((c) => c.symbol));
    try {
      for (const symbol of await inputs.foList()) wanted.add(symbol);
    } catch (error) {
      notes.push(`Only the Nifty 100 was used: ${describeError(error)}`);
    }
    // Without this list the picks could contain stocks under surveillance.
    const blocked = await prices.surveillance(signalDate);
    const exDate = new Set(
      (await prices.actions(tradeDate, tradeDate)).map((a) => a.symbol),
    );
    const skipped: string[] = [];
    const pool = book.shares.filter(({ symbol, lastClose }) => {
      if (!wanted.has(symbol) || !Number.isFinite(lastClose)) return false;
      if (!blocked.has(symbol) && !exDate.has(symbol)) return true;
      skipped.push(symbol);
      return false;
    });
    if (skipped.length) {
      notes.push(
        `Left out (ASM/GSM list, or split or bonus on ${tradeDate}): ${skipped
          .sort()
          .join(', ')}`,
      );
    }
    return pool;
  }

  private async prepare(
    listed: readonly Prediction[],
    market: MarketView,
    notes: string[],
    missingParts: MissingPart[],
  ): Promise<Prepared[]> {
    const { companies, inputs } = this.deps;
    const known = new Map(companies.map((c) => [c.symbol, c]));
    const news = await this.news(listed, known, notes, missingParts);
    const missing = new Map<string, string[]>();
    const prepared: Prepared[] = [];
    for (const p of listed) {
      let fundamentals: Prepared['fundamentals'];
      if (inputs.fundamentals) {
        fundamentals = await inputs
          .fundamentals(p.symbol)
          .catch(() => missingFundamentals('FAILED'));
        const why = fundamentals.missing;
        if (why) {
          const note = MISSING_NOTES[why];
          missing.set(note, [...(missing.get(note) ?? []), p.symbol]);
        }
      }
      prepared.push({
        ...p,
        company: known.get(p.symbol)?.name ?? p.symbol,
        industry: known.get(p.symbol)?.industry ?? '',
        reason: reasonFor(p, market),
        news: news.get(p.symbol) ?? [],
        ...(fundamentals ? { fundamentals } : {}),
      });
    }
    if (!inputs.fundamentals) {
      notes.push('No fundamentals: DALALOS_API_KEY is not set');
    }
    for (const [note, symbols] of missing) {
      notes.push(`No fundamentals for ${symbols.join(', ')}. ${note}`);
    }
    return prepared;
  }

  private async news(
    listed: readonly Prediction[],
    known: ReadonlyMap<string, Company>,
    notes: string[],
    missing: MissingPart[],
  ): Promise<Map<string, NewsItem[]>> {
    const { inputs, clock } = this.deps;
    const { lookbackHours, perStock, maxChars } = this.cfg.news;
    const found = new Map<string, NewsItem[]>();
    const mapper = new SymbolMapper();
    const names: Record<string, string> = {};
    for (const { symbol } of listed) {
      const name = known.get(symbol)?.name;
      if (name) names[`NSE:${symbol}`] = name;
    }
    mapper.add(
      listed.map((p) => `NSE:${p.symbol}`),
      names,
    );
    try {
      const since = clock.now().getTime() - lookbackHours * HOUR_MS;
      const all = await inputs.announcements(new Date(since));
      for (const a of all) {
        const symbol = mapper.map(a.symbol, a.companyName)?.slice(4);
        if (!symbol || a.publishedAt.getTime() < since || isRoutine(a)) {
          continue;
        }
        const items = found.get(symbol) ?? [];
        items.push({
          subject: a.subject,
          text: (a.body ?? '').slice(0, maxChars),
          publishedAt: a.publishedAt.toISOString(),
        });
        found.set(symbol, items);
      }
    } catch (error) {
      missing.push('news');
      notes.push(`No news: ${describeError(error)}`);
    }
    for (const [symbol, items] of found) {
      items.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
      found.set(symbol, items.slice(0, perStock));
    }
    return found;
  }

  /** Fills in what happened to earlier picks, from the daily prices. */
  private async settle(book: PriceBook): Promise<PickResult[]> {
    const { store } = this.deps;
    const shares = new Map(book.shares.map((s) => [s.symbol, s]));
    const results: PickResult[] = [];
    for (const p of await store.openPicks()) {
      const share = shares.get(p.symbol);
      const at = book.dates.indexOf(p.signalDate);
      if (!share || at < 0 || book.dates[at + 1] !== p.tradeDate) continue;
      const horizon =
        p.kind === 'INTRADAY' ? this.cfg.intraday : this.cfg.swing;
      const played = playOut(
        share,
        at,
        p.side,
        p.stopPct,
        p.targetPct,
        horizon.sessions,
      );
      const best = bestMove(share, at, p.side, horizon.sessions);
      // A swing pick waits for its last day, so that `best` is complete.
      if (!played || best === undefined) continue;
      results.push({
        tradeDate: p.tradeDate,
        symbol: p.symbol,
        exitDate: book.dates[at + played.sessions],
        outcome: played.outcome,
        entryPrice: share.open[at + 1],
        movePct: played.movePct,
        netPct: played.movePct - horizon.costPct,
        bestPct: best,
      });
    }
    if (results.length) await store.saveResults(results);
    return results;
  }

  private say(text: string): void {
    this.deps.progress?.(text);
  }
}

/**
 * A stock belongs to the kind in whose ranking it stands higher; the list
 * holds the best of each kind. `ranked` is in the order of PICK_KINDS.
 */
export function shortlist(
  ranked: readonly (readonly Prediction[])[],
  listed: PicksConfig['listed'],
): Prediction[] {
  const orders = ranked.map((list) =>
    [...list].sort(
      (a, b) =>
        b.predictedNetPct - a.predictedNetPct ||
        a.symbol.localeCompare(b.symbol),
    ),
  );
  const best = new Map<string, { list: number; rank: number }>();
  orders.forEach((order, list) =>
    order.forEach(({ symbol }, rank) => {
      const other = best.get(symbol);
      if (!other || rank < other.rank) best.set(symbol, { list, rank });
    }),
  );
  return orders.flatMap((order, list) =>
    order
      .filter(({ symbol }) => best.get(symbol)?.list === list)
      .slice(0, listed[PICK_KINDS[list]]),
  );
}

export function marketView(
  book: PriceBook,
  pool: readonly ShareHistory[],
  at: number,
  sessions = picksConfig.model.marketAverageSessions,
): MarketView {
  const { close } = book.market;
  const mean = (values: Float64Array, count: number) => {
    const recent = values
      .slice(Math.max(0, at - count + 1), at + 1)
      .filter(Number.isFinite);
    return recent.reduce((a, b) => a + b, 0) / recent.length;
  };
  const above = pool.filter((s) => s.close[at] > mean(s.close, 50)).length;
  return {
    regime: book.regime[at] > 0 ? 'STRONG' : 'WEAK',
    aboveAveragePct: (close[at] / mean(close, sessions) - 1) * 100,
    move5Pct: (close[at] / close[Math.max(0, at - 5)] - 1) * 100,
    breadthPct: (above / Math.max(1, pool.length)) * 100,
  };
}
