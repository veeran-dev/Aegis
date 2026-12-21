import { costRates, type CostRates } from '../config/costs';

export interface CostBreakdown {
  brokerage: number;
  stt: number;
  exchangeTxn: number;
  sebiFee: number;
  stampDuty: number;
  gst: number;
  total: number;
}

const CRORE = 1e7;
const round2 = (value: number): number => Math.round(value * 100) / 100;

export class MissingCostRatesError extends Error {
  constructor(date: string) {
    super(`No cost rates are effective on ${date}`);
    this.name = 'MissingCostRatesError';
  }
}

/** The rates in force on an IST date (latest entry not after it). */
export function ratesFor(
  date: string,
  rates: readonly CostRates[] = costRates,
): CostRates {
  const applicable = rates
    .filter((rate) => rate.effectiveFrom <= date)
    .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  const rate = applicable[applicable.length - 1];
  if (!rate) throw new MissingCostRatesError(date);
  return rate;
}

/** Charges for one round trip; for a short trade the sell still happens first. */
export function computeCharges(
  buyValue: number,
  sellValue: number,
  rate: CostRates,
): CostBreakdown {
  const turnover = buyValue + sellValue;
  const perOrder = (value: number) =>
    Math.min(value * rate.brokeragePct, rate.brokerageCap);
  const brokerage = round2(perOrder(buyValue) + perOrder(sellValue));
  const stt = round2(sellValue * rate.sttSellPct);
  const exchangeTxn = round2(turnover * rate.exchangeTxnPct);
  const sebiFee = round2((turnover / CRORE) * rate.sebiFeePerCrore);
  const stampDuty = round2(buyValue * rate.stampDutyBuyPct);
  const gst = round2((brokerage + exchangeTxn + sebiFee) * rate.gstPct);
  return {
    brokerage,
    stt,
    exchangeTxn,
    sebiFee,
    stampDuty,
    gst,
    total: round2(brokerage + stt + exchangeTxn + sebiFee + stampDuty + gst),
  };
}
