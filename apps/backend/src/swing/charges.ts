import { deepFreeze } from '../config/deepFreeze';

/**
 * Zerodha delivery charges (zerodha.com/charges, checked 27 December 2026).
 * Separate from config/costs.ts, which holds the intraday rates.
 */
export const deliveryRates = deepFreeze({
  brokerage: 0,
  sttPct: 0.001,
  exchangeTxnPct: 0.0000307,
  sebiPct: 0.000001,
  stampBuyPct: 0.00015,
  gstPct: 0.18,
  /** Per share name sold in a day, whatever the quantity, GST included. */
  dpPerSale: 15.34,
});

const round2 = (value: number): number => Math.round(value * 100) / 100;

export function deliveryCharges(side: 'BUY' | 'SELL', value: number): number {
  const r = deliveryRates;
  const fees = value * (r.exchangeTxnPct + r.sebiPct) + r.brokerage;
  const sideCost = side === 'BUY' ? value * r.stampBuyPct : r.dpPerSale;
  return round2(value * r.sttPct + fees * (1 + r.gstPct) + sideCost);
}
