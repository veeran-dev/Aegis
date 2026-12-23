import { deepFreeze } from './deepFreeze';

export interface CostRates {
  /** First IST date (YYYY-MM-DD) these rates apply to. */
  effectiveFrom: string;
  /** Brokerage per executed order, as a fraction of order value. */
  brokeragePct: number;
  /** Brokerage cap per executed order, in rupees. */
  brokerageCap: number;
  sttSellPct: number;
  exchangeTxnPct: number;
  sebiFeePerCrore: number;
  stampDutyBuyPct: number;
  gstPct: number;
}

/**
 * NSE intraday equity charges. Rates change: check them against your broker's
 * charges page and add a new entry with its `effectiveFrom` date instead of
 * editing history. Reconcile with real contract notes in live mode.
 */
export const costRates: readonly CostRates[] = deepFreeze([
  {
    effectiveFrom: '2024-10-01',
    brokeragePct: 0.0003,
    brokerageCap: 20,
    sttSellPct: 0.00025,
    exchangeTxnPct: 0.0000297,
    sebiFeePerCrore: 10,
    stampDutyBuyPct: 0.00003,
    gstPct: 0.18,
  },
  {
    // NSE circular FA73061: Rs 307 per crore per side (incl. IPFT) from 1 March 2026.
    effectiveFrom: '2026-03-01',
    brokeragePct: 0.0003,
    brokerageCap: 20,
    sttSellPct: 0.00025,
    exchangeTxnPct: 0.0000307,
    sebiFeePerCrore: 10,
    stampDutyBuyPct: 0.00003,
    gstPct: 0.18,
  },
]);

export const analyticsConfig = deepFreeze({
  /** Below this many trades a result is flagged as noise. */
  lowSampleTrades: 30,
  /** Trading days per year for the Sharpe approximation. */
  tradingDaysPerYear: 252,
  newsBuckets: { strong: 0.5, mild: 0.15 },
});
