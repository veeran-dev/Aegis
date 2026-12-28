import { picksConfig, type PicksConfig } from '../config/picks';
import { riskConfig } from '../config/risk';
import { deliveryCharges } from '../swing/charges';
import { ratesFor } from '../shared/charges';
import { intradayProfit } from '../shared/plannedProfit';
import { nseTickSizeForPrice } from '../shared/tickSize';
import type { AiView, Choice, Fundamentals, Pick, Prediction } from './types';

export type Prepared = Prediction &
  Fields<'company' | 'industry' | 'reason' | 'news'> & {
    fundamentals?: Fundamentals;
    ai?: AiView;
  };
type Fields<K extends keyof Pick> = { [P in K]: Pick[P] };

const toTick = (price: number): number => {
  const tick = nseTickSizeForPrice(price);
  return Number((Math.round(price / tick) * tick).toFixed(2));
};

/** Rupees after all costs when the price moves `distance` the right way. */
export function profitOf(
  p: { kind: Pick['kind']; side: Pick['side']; close: number },
  quantity: number,
  distance: number,
  tradeDate: string,
  slippage = picksConfig.choice.slippagePct,
): number {
  if (quantity === 0) return 0;
  if (p.kind === 'INTRADAY') {
    return intradayProfit(
      {
        side: p.side,
        price: p.close,
        quantity,
        distance,
        slippagePct: slippage.INTRADAY,
      },
      ratesFor(tradeDate),
    );
  }
  const value = quantity * p.close;
  return (
    quantity * distance -
    deliveryCharges('BUY', value) -
    deliveryCharges('SELL', value + quantity * distance) -
    (slippage.SWING / 100) * value
  );
}

/**
 * Splits the budget and chooses the stocks to act on. The list must be in
 * order, best first. Sizes stay inside risk.ts; nothing here approves a trade.
 */
export function choose(
  list: readonly Prepared[],
  tradeDate: string,
  cfg: PicksConfig['choice'] = picksConfig.choice,
): Pick[] {
  const share = Math.min(
    cfg.budget / (cfg.count.INTRADAY + cfg.count.SWING),
    riskConfig.capital * riskConfig.maxPositionValuePct,
  );
  const maxLoss = riskConfig.capital * riskConfig.riskPerTradePct;
  const perIndustry = new Map<string, number>();
  const chosen = { INTRADAY: 0, SWING: 0 };
  return list.map((p, i): Pick => {
    const dir = p.side === 'BUY' ? 1 : -1;
    const at = (pct: number) => toTick(p.close * (1 + (dir * pct) / 100));
    const targetPrice = at(p.targetPct);
    const stopPrice = at(-p.stopPct);
    const likelyPrice = at(p.likelyPct);
    const quantity = Math.floor(
      Math.min(share / p.close, maxLoss / Math.abs(p.close - stopPrice)),
    );
    const profit = (price: number) =>
      profitOf(
        p,
        quantity,
        (price - p.close) * dir,
        tradeDate,
        cfg.slippagePct,
      );
    const profitAtTarget = profit(targetPrice);
    const profitAtLikely = profit(likelyPrice);
    const weak = p.fundamentals?.score;
    const sameIndustry = perIndustry.get(p.industry) ?? 0;

    let choice: Choice = 'REJECTED';
    let choiceReason: string | undefined;
    if (quantity === 0) {
      choiceReason = `one share costs more than its ₹${Math.floor(
        share,
      )} part of the budget`;
    } else if (profitAtTarget < cfg.minProfit) {
      choiceReason = `profit at the target is under ₹${cfg.minProfit}`;
    } else if (profitAtLikely <= 0) {
      choiceReason = 'the likely move does not cover the charges';
    } else if (
      p.kind === 'SWING' &&
      typeof weak === 'number' &&
      weak <= cfg.weakFundamentals
    ) {
      choiceReason = `weak fundamentals (${weak} of 100)`;
    } else if (p.ai?.verdict === 'AVOID') {
      choiceReason = 'the AI advises against it';
    } else if (chosen[p.kind] >= cfg.count[p.kind]) {
      choice = 'RESERVE';
    } else if (p.industry && sameIndustry >= cfg.perIndustry) {
      choice = 'RESERVE';
      choiceReason = `${p.industry} is already chosen`;
    } else {
      choice = 'PICK';
      chosen[p.kind] += 1;
      perIndustry.set(p.industry, sameIndustry + 1);
    }
    return {
      ...p,
      place: i + 1,
      targetPrice,
      stopPrice,
      likelyPrice,
      quantity,
      profitAtTarget,
      profitAtLikely,
      lossAtStop: -profit(stopPrice),
      choice,
      ...(choiceReason ? { choiceReason } : {}),
    };
  });
}
