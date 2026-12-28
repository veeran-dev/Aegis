# Daily picks

A list of 10 stocks for the next session, each with our own target, stop, quantity and reason. It is saved in the
database and shown at `/chart/picks.html`. **It records only.** No trading code reads it, and it places no orders.

## Use

```bash
cd apps/backend
npm run migrate            # once
npm run picks              # after 18:00, or before 09:15 the next morning
npm run picks -- --show    # only show the list, save nothing
npm run picks -- --no-ai   # leave the AI out
npm run picks:test         # the same lists for past days, from January 2025
```

It needs no Kite login and can run while Aegis is running. The first run downloads about three years of NSE's daily
files (shared with the swing commands). A list cannot be saved once its session has opened at 09:15.

## How a list is made

1. **Pool:** today's Nifty 100 and every F&O stock, without ASM/GSM stocks and splits or bonuses of that day.
2. **Prediction:** a ridge regression learns from the last 500 sessions of the 200 most traded shares. Inputs: moves over
   1, 5, 20 and 126 days, distance from the 50-day average and the 20 and 250-day highs, place of the close in the day's
   range, volume, daily range, strength of the industry, and the market regime (Nifty ETF against its 100-day average).
   It predicts how the stock should do against the average stock: the next day (intraday, buy or short) and the next 10
   days (swing, buy only).
3. **Intraday or swing:** the kind in whose ranking the stock stands higher. The list holds the best five of each.
4. **Stop and target:** intraday stop 0.5 daily ATR, kept between 0.75% and 1.5%; swing stop 2 ATR. The target is 1.5, 2
   or 2.5 times the stop, whichever did best among similar past picks.
5. **Beside the target:** how often similar picks reached it before the stop, and the price about half of them touched.
6. **News, fundamentals, AI:** NSE announcements of the last 72 hours, the DalalOS score (`DALALOS_API_KEY`, below), and one
   Claude request for the whole list (`ANTHROPIC_API_KEY`). The AI gives its own target, a verdict and a risk. Each
   part may be missing; the list then says so.
7. **Choice:** the budget (₹1,00,000) is split equally between 2 intraday and 1 swing stock. Quantity stays inside the
   order size and risk per trade of `risk.ts`. A stock is rejected when one share is over its part of the budget, the
   profit at the target after charges is under ₹240, the likely move does not cover the charges, a swing stock has weak
   fundamentals, or the AI says avoid. One stock per industry.

**DalalOS limits.** Each stock costs two MCP credits. Its free plan gives 500 MCP credits a month and 30 calls a minute
([prices](https://dalalos.in/pricing), read on 28 December 2026), so calls go one at a time, 2.2 seconds apart. Fundamentals
saved with a pick in the last 7 days are used again without asking. After a rate limit the run waits 60 seconds, at most
twice. If DalalOS still fails, saved ones up to 30 days old are used, with their date. Otherwise the list says why they are
missing: rate limit, monthly credits used up, or not available.

Settings are in `src/config/picks.ts`. The next run fills in how earlier picks did, from NSE's daily prices, assuming entry
at the open. When a day touched both the stop and the target, the stop counts.

## What the test on past days showed

January 2022 to December 2026, best 3 a day of each kind, prices only:

| | Picks | Won | Target reached | After costs | t | Better than the average stock | t |
|---|---|---|---|---|---|---|---|
| Intraday | 3,699 | 41% | 11% | -0.12% | -3.7 | +0.10% | 3.4 |
| Swing | 3,672 | 45% | 6% | -0.21% | -0.9 | +0.15% | 1.2 |

- **Neither passed.** Do not trade from this list.
- The intraday prediction does carry information: before costs its picks made +0.14%, and they beat the average stock in
  both halves of the period. The assumed cost of 0.256% is larger.
- The swing prediction could not be told apart from luck.
- News, fundamentals and the AI are not in this test. An AI may remember old dates, so it can only be judged on new days.
