# Daily picks

A list of 10 stocks for the next session, each with our own target, stop, quantity and reason. It is saved in the
database and shown at `/chart/picks.html`. With `PICKS_TRADING=on` Aegis follows the chosen stocks live and trades them on
**paper** (below). Nothing here can place a real order.

## Use

```bash
cd apps/backend
npm run migrate            # once
npm run picks              # after 18:00, or before 09:15 the next morning
npm run picks -- --show    # only show the list, save nothing
npm run picks -- --no-ai   # leave the AI out
npm run picks -- --morning # what `npm run day` runs, see below
npm run picks:test         # the same lists for past days, from January 2025
```

It needs no Kite login and can run while Aegis is running. The first run downloads about three years of NSE's daily
files (shared with the swing commands). A list cannot be saved once its session has opened at 09:15.

**Every morning** `npm run day` makes a new list before it starts Aegis, so that filings of the evening and night count. It
costs one AI request. The last line says which list today uses. The list saved the evening before stays when the new one

- fails, or takes longer than 5 minutes;
- has no news or no AI view, although they are set up;
- would come too late: from 09:05 on Aegis starts at once.

A list made less than 45 minutes ago is not made again. If Aegis had already read an older list today, its stocks that are
not on the new one are given up. Making a list in the evening is still useful: it is the reserve for the morning.

**News after the list.** Aegis reads filings from 08:30 on, but its check before an entry (`HIGH_IMPACT_NEWS`) looks back
30 minutes only (`risk.ts`). At 09:30 it sees filings from 09:00 on. Older ones count only through the list.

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
6. **News, fundamentals, AI:** NSE announcements of the last 72 hours (NSE's list by date; if it fails in the evening, the
   RSS feed, which holds the current day only), the DalalOS score (`DALALOS_API_KEY`, below), and one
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

## Paper trades of the chosen picks

Off by default. Set `PICKS_TRADING=on` in `apps/backend/.env`, make the list **before** Aegis starts its day (`npm run day`
does), and restart Aegis outside 09:15 to 15:30. It works in paper mode only. Market Desk shows the chosen
stocks with live price, target, stop and result; the Daily Picks page keeps the record.

1. **Which:** the stocks marked `PICK`, so up to 2 intraday and 1 swing. Reserves are not traded.
2. **Entry:** at the first live price from 09:30, the start of the entry window in `risk.ts`, that passes every check of
   the risk manager. After 10:00 the pick is given up, and the screen says which check refused it. The past test below
   entered at the 09:15 open, so its results are not exactly comparable.
3. **Stop and target:** the pick's percentages, measured from the real entry price.
4. **Quantity:** the pick's own, or fewer when a limit allows fewer.
5. **Exit:** target, stop, or 15:15. Intraday ends the same day, swing on its 10th session. The kill switch closes
   intraday picks; swing picks keep their stop. A fill is one tick worse than the last price, or the bid or ask if worse.
6. **Separate:** own table (`pick_trades`) and own paper money, one account for each kind. Nothing is added to the normal
   orders, positions, analytics or daily loss limit. Prices of these stocks do not reach the normal setups or replays.
7. **News:** see below.
8. **Restarts:** trades are saved and go on. An intraday trade left open when Aegis was off at 15:15 is closed at its
   last seen price and marked.

**Limits.** Intraday picks use all of `risk.ts`. Swing picks use it too, except three limits meant for trades closed the
same day: the maximum stop distance and number of open positions come from `swingRisk.ts`, and the total open risk is not
applied. Splits and bonuses are adjusted when `npm run picks` has loaded them. A held share that opens 30% or more away
without a known reason is not sold, only marked.

### News about the picks

With `ANTHROPIC_API_KEY` set, Aegis reads NSE's company filings every 2.5 minutes from 08:30 to 15:30 and Claude scores
them. This covers filings only, not newspapers or television. For the chosen picks:

- Every scored filing is shown on the pick and saved with its trade.
- **The rule:** a filing of HIGH impact with a sentiment of 0.5 or more against the trade closes an open trade at the next
  price, or gives up a pick that has not entered. This is the limit the normal trades use (`newsExitScore`).
- **Off by default.** `PICKS_NEWS_EXIT=on` makes it act. While off, the trade goes on and the screen shows what the rule
  would have done; the Daily Picks page adds up the difference over all finished trades.
- **Overnight:** when the day starts, filings published since a held swing trade was last watched are read as well. They
  act once the market is open. If NSE does not answer after five tries, Market Desk says so.
- News never opens a trade, adds shares or moves a stop or target. Good news changes nothing.
- A share that opens 30% or more away is still not sold by itself, also with bad news.
- Separately, a check of `risk.ts` refuses an entry within 30 minutes of HIGH impact news against it, also with the rule
  off.

## What the test on past days showed

January 2022 to December 2026, best 3 a day of each kind, prices only:

| | Picks | Won | Target reached | After costs | t | Better than the average stock | t |
|---|---|---|---|---|---|---|---|
| Intraday | 3,699 | 41% | 11% | -0.12% | -3.7 | +0.10% | 3.4 |
| Swing | 3,672 | 45% | 6% | -0.21% | -0.9 | +0.15% | 1.2 |

- **Neither passed.** Do not trade this list with real money.
- The intraday prediction does carry information: before costs its picks made +0.14%, and they beat the average stock in
  both halves of the period. The assumed cost of 0.256% is larger.
- The swing prediction could not be told apart from luck.
- News, fundamentals and the AI are not in this test. An AI may remember old dates, so it can only be judged on new days.
