# Test plan: stocks in play

Written on 24 December 2026, **before** the test was run. The rules, costs and pass mark below are fixed in `src/research/plan.ts` and the script has no option to change them. If one changes after results are seen, the result no longer counts.

## Why

In earlier tests on 46 stocks, a break of the first 30 minutes' range made almost nothing on average. One filter looked better in every group: unusually high opening volume plus a move at least 1% stronger than Nifty. It was the best of about ten filters tried, so it may be luck. This test uses stocks that were not part of that search.

## Test 1: does it make money on unseen stocks?

| Item                  | Rule                                                                                                                                                                                                                                                             |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stocks                | The Nifty 500 file, minus the 46 stocks already looked at                                                                                                                                                                                                        |
| Period                | 17 October 2024 to 23 December 2026, 15-minute candles                                                                                                                                                                                                           |
| Stock-day is eligible | 20 earlier sessions; previous close at least ₹100; average daily turnover over 20 sessions at least ₹25 crore; opening gap under 20% (bigger ones are treated as bad data)                                                                                       |
| In play               | First 15-minute volume at least 1.5 times its average over the previous 14 sessions                                                                                                                                                                              |
| Entry signal          | The first 15-minute close, from 10:00 to 12:00, beyond the high or low of 09:15–09:45. At that close the move since yesterday must beat Nifty's by more than 1%, in the trade's direction. If the first break does not qualify, the stock is skipped for the day |
| Entry price           | Open of the next 15-minute candle                                                                                                                                                                                                                                |
| Exit                  | Stop at the other side of the 30-minute range, otherwise 15:15. When a candle opens beyond the stop, the open is used                                                                                                                                            |
| Costs                 | Actual charges for a ₹50,000 trade on that date, plus 0.15% slippage for the round trip                                                                                                                                                                          |

**It passes only if all of these hold, after costs:**

1. At least 500 trades.
2. The average trade is above zero, with a t-value of at least 3 (days, not trades, count as independent).
3. The average is above zero in both halves of the period.
4. The average stays above zero without the five best days.

The bar is higher than usual (t of 3, not 2) because this filter was picked from about ten.

**Also reported, but not part of the pass mark:** buys and sells separately, other slippage levels, all breakouts without the filter, and the trades Aegis could take inside `risk.ts` (stop at most 1.5% away, 2 open positions, 5 trades a day, highest opening volume first).

## Test 2: what does slippage really cost?

From the bid and ask prices Aegis has recorded: once a minute per stock between 09:45 and 15:15, the cost of buying ₹50,000 at the ask side and selling it at the bid side at that moment, as a percentage of the mid price. If the typical cost for smaller stocks is above 0.15%, a pass in test 1 does not count.

## Known weak points

- The stock list is today's Nifty 500, so companies that did badly and dropped out are missing. That flatters buys more than sells.
- 15-minute candles do not show the order of moves inside a candle. When the stop is touched, the test assumes it was hit.
- Aegis has mostly recorded large companies, so test 2 may understate slippage for smaller ones.

## After the result

- **Pass:** build it in Aegis as a paper-only setup next.
- **Fail:** stop looking for intraday entries based on price and volume.

## Running it

Run both in `apps/backend`. Neither places orders or changes the trading code; the first only writes to `data/research/`, the second also opens the database read-only.

1. Save the Nifty 500 list as `data-ref/ind_nifty500list.csv` ("Index Constituent" on <https://www.niftyindices.com/indices/equity/broad-based-indices/Nifty-500>).
2. `npm run research:slippage`
3. **Stop Aegis** and wait until the market is closed: a second Kite login ends the first one. Then `npm run research:in-play -- --check` tries the login with 3 stocks, and `npm run research:in-play` runs the test. Log in when it prints the link. Downloads are kept, so it can be stopped and started again.
