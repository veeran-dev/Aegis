import { istDate, istMinutesOfDay, parseHhmm } from '../clock/ist';
import type { RiskConfig } from '../config/risk';
import { rules } from '../config/rules';
import { MissingCostRatesError, ratesFor } from '../shared/charges';
import { costToRiskOf } from '../shared/tradeCost';
import type { AccountState, RiskCheckResult } from '../types/risk';
import type { Signal } from '../types/signal';
import { capitalLeft, lossIfAllStopsHit } from './portfolio';
import type { MarketView } from './ports';
import type { SizeBreakdown } from './sizer';

const FIVE_MINUTES_MS = 5 * 60_000;
const MINUTE_MS = 60_000;
const EPSILON = 1e-9;

export interface CheckInput {
  signal: Signal;
  account: AccountState;
  market: MarketView;
  cfg: RiskConfig;
  size: SizeBreakdown;
}

export type RiskCheck = (input: CheckInput) => RiskCheckResult;

const result = (
  id: string,
  passed: boolean,
  detail: string,
): RiskCheckResult => ({ id, passed, detail });

const pct = (value: number): string => `${(value * 100).toFixed(3)}%`;

/** Open positions plus approved-but-unfilled entries. */
const heldSlots = (account: AccountState): number =>
  account.openPositions.length + account.pending.length;

const lossSoFar = (account: AccountState): number =>
  -(account.realizedPnl + account.unrealizedPnl);

export const killSwitchOff: RiskCheck = ({ account }) =>
  result(
    'KILL_SWITCH',
    !account.killSwitch,
    account.killSwitch ? 'kill switch is on' : 'kill switch off',
  );

export const dailyLossLimit: RiskCheck = ({ account, cfg }) => {
  const limit = account.capital * cfg.dailyLossLimitPct;
  const loss = lossSoFar(account);
  return result(
    'DAILY_LOSS_LIMIT',
    loss < limit,
    `loss ${loss.toFixed(2)} vs limit ${limit.toFixed(2)}`,
  );
};

export const maxTradesPerDay: RiskCheck = ({ account, cfg }) => {
  const trades = account.tradesToday + account.pending.length;
  return result(
    'MAX_TRADES_DAY',
    trades < cfg.maxTradesPerDay,
    `${trades} trades (incl. pending) of ${cfg.maxTradesPerDay}`,
  );
};

export const maxOpenPositions: RiskCheck = ({ account, cfg }) =>
  result(
    'MAX_OPEN_POSITIONS',
    heldSlots(account) < cfg.maxOpenPositions,
    `${heldSlots(account)} open or pending of ${cfg.maxOpenPositions}`,
  );

export const onePositionPerSymbol: RiskCheck = ({ signal, account }) => {
  const held =
    account.openPositions.some((p) => p.symbol === signal.symbol) ||
    account.pending.some((p) => p.symbol === signal.symbol);
  return result(
    'ONE_POSITION_PER_SYMBOL',
    !held,
    held ? `${signal.symbol} already open or pending` : 'no position in symbol',
  );
};

/**
 * One bet per sector (F6) and per business group, counting approved entries
 * that have not filled yet. An unknown sector counts as related.
 * The signal engine applies F6 when it evaluates; two signals from the same
 * candle are only seen one after the other here.
 */
export const oneSectorPosition: RiskCheck = ({ market }) =>
  result(
    'SECTOR_LIMIT',
    market.relatedHolding === undefined,
    market.relatedHolding
      ? `${market.relatedHolding.symbol} is open or pending: ${market.relatedHolding.reason}`
      : 'no related position',
  );

export const lossStreak: RiskCheck = ({ account, cfg }) =>
  result(
    'LOSS_STREAK',
    account.lossesInARow < cfg.maxLossesInARow,
    `${account.lossesInARow} losses in a row (limit ${cfg.maxLossesInARow})`,
  );

export const timeWindow: RiskCheck = ({ market, cfg }) => {
  const minutes = istMinutesOfDay(market.now);
  const start = parseHhmm(cfg.entryWindow.start);
  const end = parseHhmm(cfg.entryWindow.end);
  return result(
    'TIME_WINDOW',
    minutes >= start && minutes < end,
    `entry window ${cfg.entryWindow.start}-${cfg.entryWindow.end}`,
  );
};

/** The stop exists, is on the correct side, and the claimed risk matches it. */
export const stopLossPresent: RiskCheck = ({ signal }) => {
  const { entry, stopLoss, riskPerShare, side } = signal;
  const finite = [entry, stopLoss, riskPerShare].every(Number.isFinite);
  const correctSide = side === 'BUY' ? stopLoss < entry : stopLoss > entry;
  const consistent =
    Math.abs(Math.abs(entry - stopLoss) - riskPerShare) <= 1e-6;
  return result(
    'STOP_LOSS_PRESENT',
    finite && stopLoss > 0 && correctSide && consistent,
    `entry ${entry}, stop ${stopLoss}, claimed risk ${riskPerShare}, side ${side}`,
  );
};

export const minStopDistance: RiskCheck = ({ signal, cfg, size }) => {
  const distance = size.riskPerShare / signal.entry;
  return result(
    'MIN_STOP_DISTANCE',
    distance >= cfg.minStopDistancePct - EPSILON,
    `stop distance ${pct(distance)} >= ${pct(cfg.minStopDistancePct)}`,
  );
};

export const maxStopDistance: RiskCheck = ({ signal, cfg, size }) => {
  const distance = size.riskPerShare / signal.entry;
  return result(
    'MAX_STOP_DISTANCE',
    distance <= cfg.maxStopDistancePct + EPSILON,
    `stop distance ${pct(distance)} <= ${pct(cfg.maxStopDistancePct)}`,
  );
};

export const minRewardRisk: RiskCheck = ({ signal, cfg, size }) => {
  const reward =
    signal.side === 'BUY' ? signal.t2 - signal.entry : signal.entry - signal.t2;
  const ratio = size.riskPerShare > 0 ? reward / size.riskPerShare : 0;
  const { t1ExitFrac, t1R } = rules.targets;
  const blended = t1ExitFrac * t1R + (1 - t1ExitFrac) * ratio;
  return result(
    'MIN_REWARD_RISK',
    ratio >= cfg.minRewardRisk - EPSILON,
    `reward/risk ${ratio.toFixed(2)} >= ${
      cfg.minRewardRisk
    }; blended ${blended.toFixed(2)}R`,
  );
};

export const costToRisk: RiskCheck = ({ signal, market, cfg, size }) => {
  let cost;
  try {
    cost = costToRiskOf(
      { ...signal, quantity: size.quantity, riskPerShare: size.riskPerShare },
      ratesFor(istDate(market.now)),
    );
  } catch (error) {
    if (!(error instanceof MissingCostRatesError)) throw error;
    return result('COST_TO_RISK', false, error.message);
  }
  if (!cost) {
    return result('COST_TO_RISK', false, 'invalid prices, quantity, or risk');
  }
  return result(
    'COST_TO_RISK',
    Number.isFinite(cost.ratio) && cost.ratio <= cfg.maxCostToRiskR + EPSILON,
    `charges ₹${cost.charges.toFixed(2)}, risk ₹${cost.risk.toFixed(
      2,
    )}, ${cost.ratio.toFixed(4)}R <= ${cfg.maxCostToRiskR}R`,
  );
};

export const riskPerTrade: RiskCheck = ({ account, cfg, size }) =>
  result(
    'RISK_PER_TRADE',
    size.byRisk >= 1,
    `budget ${(account.capital * cfg.riskPerTradePct).toFixed(2)} allows ${
      size.byRisk
    } shares at ${size.riskPerShare.toFixed(2)} risk each`,
  );

export const maxPositionValue: RiskCheck = ({ cfg, size }) =>
  result(
    'MAX_POSITION_VALUE',
    size.byValue >= 1,
    `${pct(cfg.maxPositionValuePct)} of capital allows ${size.byValue} shares`,
  );

export const marginAvailable: RiskCheck = ({ account, size }) =>
  result(
    'MARGIN_AVAILABLE',
    Number.isFinite(account.availableMargin) && size.byMargin >= 1,
    `available margin ${account.availableMargin} allows ${size.byMargin} shares`,
  );

/** Only money not already used by other trades may be spent. */
export const capitalAvailable: RiskCheck = ({ account, size }) =>
  result(
    'CAPITAL_AVAILABLE',
    size.byCapital >= 1,
    `₹${capitalLeft(account).toFixed(2)} not yet used allows ${
      size.byCapital
    } shares`,
  );

/**
 * If every open and pending trade and this one were stopped out, the day must
 * still end within the daily loss limit.
 */
export const totalOpenRisk: RiskCheck = ({ account, cfg, size }) => {
  const limit = account.capital * cfg.dailyLossLimitPct;
  const worst = lossIfAllStopsHit(account) + size.quantity * size.riskPerShare;
  return result(
    'TOTAL_OPEN_RISK',
    worst <= limit + EPSILON,
    `₹${worst.toFixed(2)} lost if all stops are hit, limit ₹${limit.toFixed(
      2,
    )}`,
  );
};

export const priceSanity: RiskCheck = ({ signal, market, cfg }) => {
  const ltp = market.quote?.ltp;
  if (ltp === undefined || !(ltp > 0)) {
    return result('PRICE_SANITY', false, 'no last traded price');
  }
  const deviation = Math.abs(signal.entry - ltp) / ltp;
  return result(
    'PRICE_SANITY',
    deviation <= cfg.maxEntryDeviationPct + EPSILON,
    `entry ${signal.entry} vs LTP ${ltp}: ${pct(deviation)} <= ${pct(
      cfg.maxEntryDeviationPct,
    )}`,
  );
};

export const spreadCheck: RiskCheck = ({ market, cfg }) => {
  const { quote } = market;
  if (
    !quote ||
    quote.bestBid === undefined ||
    quote.bestAsk === undefined ||
    !(quote.ltp > 0)
  ) {
    return result('SPREAD_CHECK', false, 'no bid/ask available');
  }
  const spread = (quote.bestAsk - quote.bestBid) / quote.ltp;
  return result(
    'SPREAD_CHECK',
    spread >= 0 && spread <= cfg.maxSpreadPct + EPSILON,
    `spread ${pct(spread)} <= ${pct(cfg.maxSpreadPct)}`,
  );
};

/** Enough visible depth on the side we trade against (rule F5's second half). */
export const depthCheck: RiskCheck = ({ signal, market, cfg, size }) => {
  const { quote } = market;
  const depth =
    signal.side === 'BUY' ? quote?.depthSellQty : quote?.depthBuyQty;
  if (depth === undefined)
    return result('DEPTH_CHECK', false, 'no depth available');
  return result(
    'DEPTH_CHECK',
    depth >= cfg.depthMultiple * size.quantity,
    `depth ${depth} >= ${cfg.depthMultiple} x quantity ${size.quantity}`,
  );
};

export const circuitCheck: RiskCheck = ({ market, cfg }) => {
  const { quote } = market;
  if (
    !quote ||
    quote.upperCircuit === undefined ||
    quote.lowerCircuit === undefined ||
    !(quote.ltp > 0)
  ) {
    return result('CIRCUIT_CHECK', false, 'circuit limits unknown');
  }
  const toUpper = (quote.upperCircuit - quote.ltp) / quote.ltp;
  const toLower = (quote.ltp - quote.lowerCircuit) / quote.ltp;
  return result(
    'CIRCUIT_CHECK',
    toUpper >= cfg.circuitBufferPct && toLower >= cfg.circuitBufferPct,
    `${pct(toUpper)} to upper and ${pct(toLower)} to lower circuit (min ${pct(
      cfg.circuitBufferPct,
    )})`,
  );
};

export const asmGsm: RiskCheck = ({ signal, market }) =>
  result(
    'ASM_GSM',
    !market.restricted,
    market.restricted
      ? `${signal.symbol} is on an ASM/GSM list`
      : 'not restricted',
  );

export const highImpactNews: RiskCheck = ({ signal, market, cfg }) => {
  const from =
    market.now.getTime() - cfg.highImpactNewsLookbackMinutes * MINUTE_MS;
  const against = market.recentNews.filter(
    (news) =>
      news.symbol === signal.symbol &&
      news.impact === 'HIGH' &&
      news.at.getTime() >= from &&
      (signal.side === 'BUY' ? news.sentiment < 0 : news.sentiment > 0),
  );
  return result(
    'HIGH_IMPACT_NEWS',
    against.length === 0,
    against.length === 0
      ? 'no high-impact news against the trade'
      : `${against.length} high-impact news item(s) against the trade in the last ${cfg.highImpactNewsLookbackMinutes} min`,
  );
};

export const signalFresh: RiskCheck = ({ signal, market, cfg }) => {
  const age = market.now.getTime() - signal.createdAt.getTime();
  const maxAge = cfg.signalFreshCandles * FIVE_MINUTES_MS;
  return result(
    'SIGNAL_FRESH',
    age <= maxAge && market.now.getTime() <= signal.validUntil.getTime(),
    `age ${Math.round(age / 1000)}s <= ${
      maxAge / 1000
    }s and not past validUntil`,
  );
};

export const symbolCooldown: RiskCheck = ({ signal, account, market, cfg }) => {
  const stoppedAt = account.lastStopOutAt[signal.symbol];
  if (!stoppedAt) return result('COOLDOWN', true, 'no stop-out today');
  const minutes = (market.now.getTime() - stoppedAt.getTime()) / MINUTE_MS;
  return result(
    'COOLDOWN',
    minutes >= cfg.symbolCooldownMinutes,
    `${minutes.toFixed(1)} min since the last stop-out (cooldown ${
      cfg.symbolCooldownMinutes
    })`,
  );
};

export const feedHealthy: RiskCheck = ({ market }) =>
  result(
    'FEED_HEALTH',
    market.feed === 'HEALTHY',
    `feed ${market.feed ?? 'unknown'}`,
  );

/**
 * Every check, in the order they are reported. All of them always run so a
 * rejection lists every failed check.
 */
export const RISK_CHECKS: readonly RiskCheck[] = [
  killSwitchOff,
  dailyLossLimit,
  maxTradesPerDay,
  maxOpenPositions,
  onePositionPerSymbol,
  oneSectorPosition,
  lossStreak,
  timeWindow,
  stopLossPresent,
  minStopDistance,
  maxStopDistance,
  minRewardRisk,
  costToRisk,
  riskPerTrade,
  maxPositionValue,
  marginAvailable,
  capitalAvailable,
  totalOpenRisk,
  priceSanity,
  spreadCheck,
  depthCheck,
  circuitCheck,
  asmGsm,
  highImpactNews,
  signalFresh,
  symbolCooldown,
  feedHealthy,
];
