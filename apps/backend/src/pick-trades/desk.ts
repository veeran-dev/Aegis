import type { Cancel, Clock } from '../clock/clock';
import { istDate, istDayStart, istMinutesOfDay, parseHhmm } from '../clock/ist';
import { executionConfig } from '../config/execution';
import { marketConfig } from '../config/market';
import { picksConfig } from '../config/picks';
import { pickTradesConfig, type PickTradesConfig } from '../config/pickTrades';
import { riskConfig } from '../config/risk';
import { rules } from '../config/rules';
import type { AppLogger } from '../logger/appLogger';
import { sessionFor } from '../market-data/sessionBuckets';
import type { NewsFlag, RestrictedList } from '../risk-manager/ports';
import { describeError } from '../shared/describeError';
import { priceChange } from '../swing/corporateActions';
import type { SwingAction } from '../swing/types';
import type { NewsScore } from '../types/news';
import type { NormalizedTick } from '../types/tick';
import { decideEntry } from './limits';
import { directionOf, lastSession, marketFill, resultOf } from './plan';
import {
  isOpen,
  type EnteredTrade,
  type NewsGap,
  type PickExitReason,
  type PickTrade,
  type PickTradesView,
  type PlannedPick,
} from './types';

export interface PickTradesStore {
  /** The chosen picks saved for that session. */
  chosen(tradeDate: string): Promise<PlannedPick[]>;
  /** Trades of that day, and every earlier one that is not finished. */
  load(tradeDate: string): Promise<PickTrade[]>;
  save(trade: PickTrade): Promise<void>;
  /** Splits, bonuses and demergers from `from` to `to`. */
  actions(from: string, to: string): Promise<SwingAction[]>;
}

export interface PickDeskDeps {
  clock: Clock;
  store: PickTradesStore;
  circuits(
    instruments: readonly string[],
  ): Promise<Record<string, { upper: number; lower: number }>>;
  restricted: RestrictedList;
  killSwitchOn: () => boolean;
  /** `read`: news arrives at all. `exit`: PICKS_NEWS_EXIT. Default: neither. */
  news?: { read: boolean; exit: boolean };
  logger: AppLogger;
  config?: PickTradesConfig;
}

export interface WatchedStock {
  instrument: string;
  company: string;
}

const instrumentOf = (t: { symbol: string }) => `NSE:${t.symbol}`;
const keyOf = (t: PickTrade) => `${t.tradeDate}:${t.symbol}`;

/** The normal trades' rule for leaving on news (M7 in docs/rules.md). */
const isAgainst = (
  side: PickTrade['side'],
  news: Pick<NewsScore, 'impact' | 'sentiment'>,
) =>
  news.impact === 'HIGH' &&
  directionOf(side) * news.sentiment <= -rules.manage.newsExitScore;

/** News the rule still has to act on; it acts once for a trade. */
const strongNews = (t: PickTrade) =>
  t.newsRule ? undefined : t.news?.find((n) => n.against);

/**
 * Follows the chosen daily picks on live prices and trades them on paper, in
 * an account of their own. It has no broker: a fill is a price written down.
 * Trades are saved, so a restart goes on where it stopped.
 */
export class PickDesk {
  private readonly cfg: PickTradesConfig;
  private day = '';
  private trades: PickTrade[] = [];
  private readonly ticks = new Map<string, NormalizedTick>();
  private limits: Awaited<ReturnType<PickDeskDeps['circuits']>> = {};
  private limitsAskedAt = -Infinity;
  private news: NewsFlag[] = [];
  private newsProblem?: string;
  private connected = false;
  /** Trades held from an earlier day that have had no price today. */
  private readonly unseen = new Set<string>();
  /** Trades whose price jumped for an unknown reason today: left alone. */
  private readonly jumped = new Set<string>();
  private actions: SwingAction[] = [];
  private readonly dirty = new Set<string>();
  private saving: Promise<void> = Promise.resolve();
  private pricesSavedAt = -Infinity;
  private cancelTimer?: Cancel;

  constructor(private readonly deps: PickDeskDeps) {
    this.cfg = deps.config ?? pickTradesConfig;
  }

  /**
   * Loads today's picks and the trades still held, and returns the stocks to
   * stream. Calling it again on the same day changes nothing.
   */
  async start(): Promise<WatchedStock[]> {
    const { clock, store, logger } = this.deps;
    const today = istDate(clock.now());
    if (today !== this.day) {
      const chosen = await store.chosen(today);
      const saved = this.dropReplaced(await store.load(today), chosen, today);
      const known = new Set(saved.map(keyOf));
      const planned = chosen
        .map((p): PickTrade => ({ ...p, status: 'WAITING' }))
        .filter((t) => !known.has(keyOf(t)));
      const all = [...saved, ...planned];
      const oldest = all
        .filter(isOpen)
        .reduce((d, t) => (t.tradeDate < d ? t.tradeDate : d), today);
      this.actions = oldest < today ? await store.actions(oldest, today) : [];
      this.trades = all;
      this.day = today;
      this.ticks.clear();
      this.limits = {};
      this.limitsAskedAt = -Infinity;
      this.news = [];
      this.newsProblem = undefined;
      this.unseen.clear();
      this.jumped.clear();
      for (const t of planned) this.dirty.add(keyOf(t));
      for (const t of this.trades) this.closeOverdue(t, today);
      logger.info('Daily picks on paper', {
        trades: this.trades.map((t) => `${t.symbol} ${t.kind} ${t.status}`),
      });
      this.flush();
    }
    this.cancelTimer ??= clock.every(this.cfg.checkEveryMs, () => this.check());
    await this.loadLimits();
    return this.active().map((t) => ({
      instrument: instrumentOf(t),
      company: t.company,
    }));
  }

  onConnection(connected: boolean): void {
    this.connected = connected;
  }

  onNews(score: NewsScore): void {
    if (score.impact === 'HIGH') {
      this.news.push({
        symbol: score.symbol,
        impact: score.impact,
        sentiment: score.sentiment,
        at: score.publishedAt,
      });
    }
    for (const t of this.active()) {
      if (instrumentOf(t) !== score.symbol) continue;
      if (t.news?.some((n) => n.id === score.announcementId)) continue;
      t.news = [
        ...(t.news ?? []),
        {
          id: score.announcementId,
          at: score.publishedAt.toISOString(),
          impact: score.impact,
          sentiment: score.sentiment,
          summary: score.summary,
          against: isAgainst(t.side, score),
        },
      ].sort((a, b) => a.at.localeCompare(b.at));
      this.dirty.add(keyOf(t));
      if (t.status === 'WAITING') this.newsBeforeEntry(t);
    }
    this.flush();
  }

  /** The stocks followed now, and from when on their news may be missing. */
  newsGaps(): NewsGap[] {
    const today = istDayStart(this.deps.clock.now());
    return this.active().map((t) => ({
      instrument: instrumentOf(t),
      since: isOpen(t)
        ? new Date((t.lastAt ?? t.enteredAt).getTime() - this.cfg.newsOverlapMs)
        : today,
    }));
  }

  /** Shown on the screen: news of some time could not be read. */
  onNewsProblem(text: string | undefined): void {
    this.newsProblem = text;
  }

  onTick(tick: NormalizedTick): void {
    const now = this.deps.clock.now();
    if (istDate(now) !== this.day) return;
    const mine = this.active().filter((t) => instrumentOf(t) === tick.symbol);
    if (mine.length === 0) return;
    const { open, close } = sessionFor(now);
    // Before the open Kite repeats yesterday's price.
    if (tick.ts < open || now < open || now >= close) return;
    if (now.getTime() - tick.ts.getTime() > marketConfig.feed.staleAfterMs) {
      return;
    }
    this.ticks.set(tick.symbol, tick);
    for (const t of mine) {
      if (isOpen(t)) this.follow(t, tick);
      else this.tryEntry(t, tick);
    }
    this.flush();
  }

  /** What the screens show; an open trade carries its result so far. */
  view(): PickTradesView {
    const today = istDate(this.deps.clock.now());
    return {
      enabled: true,
      newsRead: this.deps.news?.read ?? false,
      newsExit: this.newsExit,
      ...(this.newsProblem ? { newsProblem: this.newsProblem } : {}),
      trades: this.trades.map((t) => ({
        ...t,
        ...(isOpen(t) && t.lastPrice !== undefined
          ? resultOf(t, t.lastPrice, today)
          : {}),
        instrument: instrumentOf(t),
      })),
    };
  }

  /** Stops following and waits until everything is saved. */
  async stop(): Promise<void> {
    this.cancelTimer?.();
    this.cancelTimer = undefined;
    for (const t of this.trades) if (isOpen(t)) this.dirty.add(keyOf(t));
    this.flush();
    await this.saving;
  }

  private get newsExit(): boolean {
    return this.deps.news?.exit ?? false;
  }

  private newsBeforeEntry(t: PickTrade): void {
    const reason = strongNews(t);
    if (!reason) return;
    t.newsRule = { at: this.deps.clock.now().toISOString() };
    if (this.newsExit) {
      this.skip(t, `Strong news against it: ${reason.summary}`, this.day);
    }
  }

  /** Ends an open trade at the price after the news, or notes that price. */
  private newsWhileOpen(t: EnteredTrade, tick: NormalizedTick): void {
    if (!strongNews(t)) return;
    const price = this.exitFill(t, tick);
    const { netPnl } = resultOf(t, price, this.day);
    t.newsRule = { at: this.deps.clock.now().toISOString(), price, netPnl };
    this.dirty.add(keyOf(t));
    if (this.newsExit) this.close(t, price, 'NEWS');
  }

  private active(): PickTrade[] {
    return this.trades.filter(
      (t) => t.status === 'OPEN' || t.status === 'WAITING',
    );
  }

  /**
   * A new list may replace one that Aegis has already read today. Its stocks
   * are planned afresh; a stock that is no longer chosen is given up, or both
   * lists would be traded.
   */
  private dropReplaced(
    saved: PickTrade[],
    chosen: readonly PlannedPick[],
    today: string,
  ): PickTrade[] {
    const now = this.deps.clock.now();
    const beforeOpen = now < sessionFor(now).open;
    const symbols = new Set(chosen.map((p) => p.symbol));
    return saved.filter((t) => {
      if (t.tradeDate !== today) return true;
      const untouched =
        t.status === 'WAITING' || (t.status === 'SKIPPED' && beforeOpen);
      if (!untouched) return true;
      if (symbols.has(t.symbol)) return false;
      if (t.status === 'WAITING') {
        this.skip(t, 'Not on the newest list for today', today);
      }
      return true;
    });
  }

  /** Trades that should have ended on an earlier day, while Aegis was off. */
  private closeOverdue(t: PickTrade, today: string): void {
    if (t.status === 'WAITING' && t.tradeDate < today) {
      this.skip(t, 'Aegis was not running at the entry time', t.tradeDate);
    } else if (isOpen(t) && t.exitBy < today) {
      this.close(t, t.lastPrice ?? t.entryPrice, 'NOT_WATCHED', t.exitBy);
    } else if (isOpen(t) && istDate(t.enteredAt) < today) {
      this.unseen.add(keyOf(t));
    }
  }

  private tryEntry(t: PickTrade, tick: NormalizedTick): void {
    const now = this.deps.clock.now();
    const minutes = istMinutesOfDay(now);
    if (
      minutes < parseHhmm(riskConfig.entryWindow.start) ||
      minutes >= parseHhmm(this.cfg.enterUntil)
    ) {
      return;
    }
    const entry = marketFill(t.side, tick, executionConfig.paper.slippageTicks);
    const limits = this.limits[tick.symbol];
    const decision = decideEntry(
      t,
      entry,
      this.trades,
      {
        now,
        feed: this.connected ? 'HEALTHY' : 'DOWN',
        quote: {
          ltp: tick.price,
          ...(tick.bestBid !== undefined ? { bestBid: tick.bestBid } : {}),
          ...(tick.bestAsk !== undefined ? { bestAsk: tick.bestAsk } : {}),
          ...(tick.depthBuyQty !== undefined
            ? { depthBuyQty: tick.depthBuyQty }
            : {}),
          ...(tick.depthSellQty !== undefined
            ? { depthSellQty: tick.depthSellQty }
            : {}),
          ...(limits
            ? { upperCircuit: limits.upper, lowerCircuit: limits.lower }
            : {}),
        },
        restricted: this.deps.restricted.isRestricted(tick.symbol),
        recentNews: this.news,
      },
      this.deps.killSwitchOn(),
    );
    t.lastPrice = tick.price;
    t.lastAt = tick.ts;
    if (!decision.approved) {
      t.note = decision.failed.map((c) => `${c.id}: ${c.detail}`).join('; ');
      return;
    }
    Object.assign(t, {
      status: 'OPEN',
      quantity: decision.quantity,
      entryPrice: entry,
      stopPrice: decision.stop,
      targetPrice: decision.target,
      enteredAt: now,
      exitBy: lastSession(
        t.tradeDate,
        t.kind === 'SWING' ? picksConfig.swing.sessions : 1,
      ),
      note:
        decision.quantity < t.plannedQuantity
          ? `The limits allowed ${decision.quantity} of ${t.plannedQuantity} shares`
          : undefined,
    } satisfies Partial<PickTrade>);
    this.dirty.add(keyOf(t));
    this.deps.logger.info('Daily pick entered on paper', {
      symbol: t.symbol,
      side: t.side,
      quantity: decision.quantity,
      entry,
      stop: decision.stop,
      target: decision.target,
    });
  }

  private follow(t: EnteredTrade, tick: NormalizedTick): void {
    if (this.unseen.delete(keyOf(t))) this.adjust(t, tick.price);
    const before = t.lastPrice ?? t.entryPrice;
    const heldOvernight = istDate(t.enteredAt) < this.day;
    const gapPct = Math.abs(tick.price / before - 1) * 100;
    if (heldOvernight && gapPct >= this.cfg.unexplainedGapPct) {
      // Keeps the old last price, so the next tick is compared with it again.
      this.jumped.add(keyOf(t));
      this.setNote(
        t,
        `Opened ${gapPct.toFixed(0)}% away from its last price ${before}. ` +
          'Check for a split or bonus; nothing is sold until then',
      );
      return;
    }
    this.jumped.delete(keyOf(t));
    t.lastPrice = tick.price;
    t.lastAt = tick.ts;
    const dir = directionOf(t.side);
    if ((tick.price - t.stopPrice) * dir <= 0) {
      this.close(t, this.exitFill(t, tick), 'STOP');
    } else if ((tick.price - t.targetPrice) * dir >= 0) {
      // A limit order: no better price than the target is assumed.
      this.close(t, t.targetPrice, 'TARGET');
    } else {
      this.newsWhileOpen(t, tick);
    }
  }

  /** Split, bonus or demerger since the last price was seen. */
  private adjust(t: EnteredTrade, open: number): void {
    const seen = istDate(t.lastAt ?? t.enteredAt);
    const change = priceChange(
      this.actions.filter((a) => a.symbol === t.symbol && a.exDate > seen),
      t.lastPrice ?? t.entryPrice,
      open,
    );
    if (change.warning) this.setNote(t, change.warning);
    if (change.effect === 'NONE') return;
    const scale = (price: number) => Number((price * change.factor).toFixed(2));
    t.entryPrice = scale(t.entryPrice);
    t.stopPrice = scale(t.stopPrice);
    t.targetPrice = scale(t.targetPrice);
    t.lastPrice = open;
    if (change.effect === 'SHARES') {
      t.quantity = Math.floor(t.quantity / change.factor + 1e-6);
    }
    this.setNote(t, `Adjusted for a split, bonus or demerger on ${this.day}`);
  }

  private setNote(t: PickTrade, note: string): void {
    if (t.note === note) return;
    t.note = note;
    this.dirty.add(keyOf(t));
    this.deps.logger.warn('Daily pick needs a look', {
      symbol: t.symbol,
      note,
    });
  }

  private exitFill(t: EnteredTrade, tick: NormalizedTick): number {
    return marketFill(
      t.side === 'BUY' ? 'SELL' : 'BUY',
      tick,
      executionConfig.paper.slippageTicks,
    );
  }

  /** Runs on a timer: ends that do not wait for a price, and saving. */
  private check(): void {
    const now = this.deps.clock.now();
    if (istDate(now) !== this.day) return;
    const minutes = istMinutesOfDay(now);
    const timeUp = minutes >= parseHhmm(rules.time.squareOff);
    const killed = this.deps.killSwitchOn();
    for (const t of this.trades) {
      if (t.status === 'WAITING') {
        if (minutes >= parseHhmm(this.cfg.enterUntil)) {
          this.skip(t, t.note ?? 'No price between the entry times', this.day);
        }
      } else if (isOpen(t)) {
        const ends = timeUp && t.exitBy <= this.day;
        // The kill switch ends the day's trading; swing picks keep their stop.
        const stopped = killed && t.kind === 'INTRADAY';
        if ((!ends && !stopped) || this.jumped.has(keyOf(t))) continue;
        const tick = this.ticks.get(instrumentOf(t));
        this.close(
          t,
          tick ? this.exitFill(t, tick) : t.lastPrice ?? t.entryPrice,
          ends ? 'TIME' : 'KILL_SWITCH',
        );
      }
    }
    if (now.getTime() - this.pricesSavedAt >= this.cfg.savePriceEveryMs) {
      this.pricesSavedAt = now.getTime();
      for (const t of this.trades) if (isOpen(t)) this.dirty.add(keyOf(t));
    }
    void this.loadLimits();
    this.flush();
  }

  private close(
    t: EnteredTrade,
    price: number,
    reason: PickExitReason,
    day = this.day,
  ): void {
    Object.assign(t, {
      status: 'CLOSED',
      exitPrice: price,
      exitReason: reason,
      exitedAt: this.deps.clock.now(),
      closedOn: day,
      ...resultOf(t, price, day),
    } satisfies Partial<PickTrade>);
    this.dirty.add(keyOf(t));
    this.deps.logger.info('Daily pick closed on paper', {
      symbol: t.symbol,
      reason,
      exit: price,
      netPnl: t.netPnl,
    });
  }

  private skip(t: PickTrade, note: string, day: string): void {
    Object.assign(t, { status: 'SKIPPED', note, closedOn: day });
    this.dirty.add(keyOf(t));
    this.deps.logger.info('Daily pick not entered', { symbol: t.symbol, note });
  }

  /** Circuit limits of waiting picks; without them no entry is allowed. */
  private async loadLimits(): Promise<void> {
    const now = this.deps.clock.now().getTime();
    const missing = this.trades
      .filter((t) => t.status === 'WAITING')
      .map(instrumentOf)
      .filter((i) => !this.limits[i]);
    if (
      missing.length === 0 ||
      now - this.limitsAskedAt < this.cfg.retryCircuitsMs
    ) {
      return;
    }
    this.limitsAskedAt = now;
    try {
      const found = await this.deps.circuits(missing);
      for (const [instrument, limit] of Object.entries(found)) {
        if (limit.lower > 0 && limit.upper > limit.lower) {
          this.limits[instrument] = limit;
        }
      }
    } catch (error) {
      this.deps.logger.warn('Circuit limits of the daily picks unavailable', {
        reason: describeError(error),
      });
    }
  }

  /** Saves changed trades in order. A failed one is tried again next time. */
  private flush(): void {
    if (this.dirty.size === 0) return;
    const batch = this.trades
      .filter((t) => this.dirty.has(keyOf(t)))
      .map((t) => ({ ...t }));
    this.dirty.clear();
    this.saving = this.saving.then(async () => {
      for (const t of batch) {
        try {
          await this.deps.store.save(t);
        } catch (error) {
          this.dirty.add(keyOf(t));
          this.deps.logger.error('Daily pick trade not saved', {
            symbol: t.symbol,
            reason: describeError(error),
          });
        }
      }
    });
  }
}
