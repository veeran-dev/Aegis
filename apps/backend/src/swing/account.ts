import { swingConfig, type SwingConfig } from '../config/swing';
import { swingRiskConfig, type SwingRiskConfig } from '../config/swingRisk';
import { deliveryCharges } from './charges';
import { priceChange } from './corporateActions';
import { currentSymbol } from './history';
import type {
  AccountState,
  ClosedTrade,
  ExitReason,
  Holding,
  Plan,
  Ranking,
  SwingAction,
  SwingBar,
  SymbolRename,
} from './types';

export interface SwingSettings {
  cfg: SwingConfig;
  risk: SwingRiskConfig;
}

export const defaultSettings: SwingSettings = {
  cfg: swingConfig,
  risk: swingRiskConfig,
};

export interface SessionInput {
  date: string;
  bars: ReadonlyMap<string, SwingBar>;
  actions: readonly SwingAction[];
  renames: readonly SymbolRename[];
}

export interface SessionResult {
  state: AccountState;
  closed: ClosedTrade[];
  /** Plain-language record of the day. */
  notes: string[];
}

export function openAccount(date: string, capital: number): AccountState {
  return {
    date,
    cash: capital,
    holdings: [],
    equity: capital,
    peak: capital,
    buyingPaused: false,
    chargesPaid: 0,
  };
}

const round2 = (value: number): number => Math.round(value * 100) / 100;
/** One price all day: a price-limit day on which an order may not fill. */
const locked = (bar: SwingBar): boolean => bar.high === bar.low;
const worthOf = (h: Holding, price = h.lastPrice): number => h.quantity * price;

/**
 * One trading day of the paper account, from NSE's daily prices: corporate
 * actions, then the plan made at the previous close (sales first, at the
 * open), then emergency stops, then the value at the close. Pure: the same
 * input always gives the same result, so missed days can be caught up later.
 */
export function advance(
  previous: AccountState,
  day: SessionInput,
  { cfg, risk }: SwingSettings = defaultSettings,
): SessionResult {
  if (day.date <= previous.date) {
    throw new Error(`${day.date} was already processed`);
  }
  const notes: string[] = [];
  const closed: ClosedTrade[] = [];
  let { cash, chargesPaid } = previous;
  let holdings: Holding[] = previous.holdings.map((h) => ({
    ...h,
    symbol: currentSymbol(h.symbol, previous.date, day.date, day.renames),
  }));

  for (const h of holdings) {
    const bar = day.bars.get(h.symbol);
    if (!bar) continue;
    cash += applyActions(h, bar, day, cfg, notes);
  }

  const sell = (h: Holding, price: number, reason: ExitReason): void => {
    const exitPrice = round2(price * (1 - cfg.slippagePct));
    const value = h.quantity * exitPrice;
    const charges = deliveryCharges('SELL', value);
    cash += value - charges;
    chargesPaid += charges;
    holdings = holdings.filter((other) => other !== h);
    const netPnl = round2(
      value - charges + h.extraCash - h.cost - h.buyCharges,
    );
    closed.push({
      symbol: h.symbol,
      quantity: h.quantity,
      entryDate: h.entryDate,
      entryPrice: h.entryPrice,
      exitDate: day.date,
      exitPrice,
      reason,
      charges: round2(h.buyCharges + charges),
      netPnl,
    });
  };

  const { plan } = previous;
  const since = plan?.signalDate ?? previous.date;
  for (const { symbol, reason } of plan?.sells ?? []) {
    const now = currentSymbol(symbol, since, day.date, day.renames);
    const h = holdings.find((x) => x.symbol === now);
    if (h) h.sellReason = h.sellReason ?? reason;
  }
  for (const h of [...holdings]) {
    if (!h.sellReason) continue;
    const bar = day.bars.get(h.symbol);
    if (bar && !locked(bar)) sell(h, bar.open, h.sellReason);
    else
      notes.push(`${h.symbol}: could not be sold, will try at the next open`);
  }

  if (plan?.buys.length) {
    const atOpen = (h: Holding) =>
      worthOf(h, day.bars.get(h.symbol)?.open ?? h.lastPrice);
    const equity = cash + holdings.reduce((sum, h) => sum + atOpen(h), 0);
    for (const wanted of plan.buys) {
      const symbol = currentSymbol(
        wanted,
        plan.signalDate,
        day.date,
        day.renames,
      );
      const bar = day.bars.get(symbol);
      if (holdings.some((h) => h.symbol === symbol)) continue;
      if (holdings.length >= risk.maxOpenPositions) {
        notes.push(`${symbol}: not bought, all ${holdings.length} places used`);
        continue;
      }
      if (!bar || locked(bar)) {
        notes.push(`${symbol}: not bought, no normal trading at the open`);
        continue;
      }
      const price = round2(bar.open * (1 + cfg.slippagePct));
      const quantity = buyQuantity(price, equity, cash, cfg, risk);
      if (quantity < 1) {
        notes.push(
          `${symbol}: not bought, not enough money for one share at ₹${price}`,
        );
        continue;
      }
      const charges = deliveryCharges('BUY', quantity * price);
      cash -= quantity * price + charges;
      chargesPaid += charges;
      holdings.push({
        symbol,
        quantity,
        entryDate: day.date,
        entryPrice: price,
        stop: round2(price * (1 - risk.emergencyStopPct)),
        cost: round2(quantity * price),
        buyCharges: charges,
        extraCash: 0,
        lastPrice: price,
        lastTraded: day.date,
        untradedSessions: 0,
      });
    }
  }

  for (const h of [...holdings]) {
    const bar = day.bars.get(h.symbol);
    if (!bar) {
      h.untradedSessions += 1;
      if (h.untradedSessions >= cfg.warnUntradedSessions) {
        notes.push(
          `${h.symbol}: no trades for ${h.untradedSessions} sessions. Check for a merger, suspension or new symbol`,
        );
      }
      continue;
    }
    h.untradedSessions = 0;
    h.lastPrice = bar.close;
    h.lastTraded = day.date;
    if (h.sellReason || bar.low > h.stop) continue;
    if (locked(bar)) {
      h.sellReason = 'STOP';
      notes.push(`${h.symbol}: stop reached but locked at one price`);
      continue;
    }
    // Bought at today's open: the stop can only be hit after that.
    sell(h, Math.min(bar.open, h.stop), 'STOP');
  }

  const equity = round2(cash + holdings.reduce((s, h) => s + worthOf(h), 0));
  const peak = Math.max(previous.peak, equity);
  const fell = equity <= peak * (1 - risk.pauseBuyingDrawdownPct);
  if (fell && !previous.buyingPaused) {
    notes.push(
      `Account is ${((1 - equity / peak) * 100).toFixed(
        1,
      )}% below its peak: buying is paused until you run --resume`,
    );
  }
  return {
    state: {
      date: day.date,
      cash: round2(cash),
      holdings,
      equity,
      peak,
      buyingPaused: previous.buyingPaused || fell,
      chargesPaid: round2(chargesPaid),
      ...(previous.lastSignal ? { lastSignal: previous.lastSignal } : {}),
    },
    closed,
    notes,
  };
}

/** Adjusts a holding on its ex-date. Returns cash received. */
function applyActions(
  h: Holding,
  bar: SwingBar,
  day: SessionInput,
  cfg: SwingConfig,
  notes: string[],
): number {
  const due = day.actions.filter(
    (a) =>
      a.symbol === h.symbol && a.exDate <= day.date && a.exDate > h.lastTraded,
  );
  const change = priceChange(due, h.lastPrice, bar.open, cfg.corporateActions);
  if (change.warning) notes.push(change.warning);
  if (change.effect === 'NONE') return 0;
  const { factor } = change;
  const cashPerShare = h.lastPrice * (1 - factor);
  h.entryPrice *= factor;
  h.stop = round2(h.stop * factor);
  h.lastPrice *= factor;
  let received: number;
  if (change.effect === 'SHARES') {
    const exact = h.quantity / factor;
    h.quantity = Math.floor(exact + 1e-9);
    received = Math.max(0, exact - h.quantity) * bar.open;
    notes.push(`${h.symbol}: ${due[0].purpose}, now ${h.quantity} shares`);
  } else {
    received = h.quantity * cashPerShare;
    notes.push(
      `${h.symbol}: ${due[0].purpose}, ₹${received.toFixed(0)} counted as cash`,
    );
  }
  received = round2(received);
  h.extraCash += received;
  return received;
}

function buyQuantity(
  price: number,
  equity: number,
  cash: number,
  cfg: SwingConfig,
  risk: SwingRiskConfig,
): number {
  const value = Math.min(
    equity / cfg.rule.holdings,
    equity * risk.maxPositionValuePct,
    (equity * risk.riskPerTradePct) / risk.emergencyStopPct,
    cash,
  );
  // Buying charges come out of the same money.
  const perShare = price + deliveryCharges('BUY', price * 1_000) / 1_000;
  return Math.max(0, Math.floor(value / perShare));
}

/** The month-end decision, made after the close from that day's ranking. */
export function planMonth(
  state: AccountState,
  ranking: Ranking,
  blocked: ReadonlySet<string>,
  { cfg, risk }: SwingSettings = defaultSettings,
): Plan {
  if (!ranking.market.strong) {
    return {
      signalDate: ranking.date,
      sells: state.holdings.map(({ symbol }) => ({
        symbol,
        reason: 'WEAK_MARKET',
      })),
      buys: [],
    };
  }
  const rankOf = new Map(ranking.ranked.map((r) => [r.symbol, r]));
  const keeps = (h: Holding) =>
    !h.sellReason &&
    (rankOf.get(h.symbol)?.rank ?? Infinity) <= cfg.rule.keepRank;
  const sells = state.holdings
    .filter((h) => !keeps(h))
    .map(({ symbol }) => ({ symbol, reason: 'RANK' as const }));
  if (state.buyingPaused) {
    return { signalDate: ranking.date, sells, buys: [] };
  }
  const held = new Set(state.holdings.map((h) => h.symbol));
  const slot = Math.min(
    state.equity / cfg.rule.holdings,
    state.equity * risk.maxPositionValuePct,
  );
  const places =
    Math.min(cfg.rule.holdings, risk.maxOpenPositions) -
    (state.holdings.length - sells.length);
  const buys = ranking.ranked
    .filter(
      (r) =>
        r.score > 0 &&
        !held.has(r.symbol) &&
        !(risk.skipSurveillance && blocked.has(r.symbol)) &&
        // One share must fit; 5% room for a higher open.
        r.close * 1.05 <= slot,
    )
    .slice(0, Math.max(0, places))
    .map((r) => r.symbol);
  return { signalDate: ranking.date, sells, buys };
}
