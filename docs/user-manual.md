# User manual: Intraday Trading System (paper mode)

A step-by-step guide to set up, run and read the results of the trading system. It is written for someone who did not build it.

> **Safety first.** The system runs in **paper mode**: it uses real market prices but only _simulated_ orders. No real money moves. Live trading is **not implemented** and the app refuses to start in any mode other than paper. Nothing here is financial advice; the strategy is an unproven starting point that paper trading is meant to test.

## Contents

1. [What the system does](#1-what-the-system-does)
2. [What you need](#2-what-you-need)
3. [One-time setup](#3-one-time-setup)
4. [Configuration files you must review](#4-configuration-files-you-must-review)
5. [A trading day, step by step](#5-a-trading-day-step-by-step)
6. [Checking that it is healthy](#6-checking-that-it-is-healthy)
7. [Reading the results](#7-reading-the-results)
8. [How a trade is decided](#8-how-a-trade-is-decided)
9. [Safety features](#9-safety-features)
10. [News scoring (optional)](#10-news-scoring-optional)
11. [Replay: re-running a recorded day](#11-replay-re-running-a-recorded-day)
12. [Command and endpoint reference](#12-command-and-endpoint-reference)
13. [Troubleshooting](#13-troubleshooting)
14. [Known limitations](#14-known-limitations)
15. [Glossary](#15-glossary)

---

## 1. What the system does

Every market day it:

1. Records live ticks from Zerodha Kite and builds 5-minute and 15-minute candles.
2. Before the open, computes the day's levels (previous day high/low, pivots, CPR, swing highs/lows) and indicators (VWAP, EMA, RSI, ATR, ADX).
3. On each closed 15m Nifty candle, determines the existing market regime (**TREND_UP**, **TREND_DOWN** or **SIDEWAYS**). It also reports ADX trend strength, EMA slope and ATR-based volatility as diagnostics only.
4. Checks three setups on every closed 5m candle: **ORB** (opening range breakout), **LEVEL_BREAKOUT** and **VWAP_PULLBACK**, long and short.
5. Passes each signal to the **Risk Manager**, which decides yes or no and the share quantity.
6. Passes approved signals to **Execution**, which places a simulated entry order and a protective stop, takes partial profit at target 1, and exits at target 2, stop, or the 15:15 square-off.
7. Saves everything to the database and, after the close, builds per-trade analytics you can view in a dashboard.

```
Kite ticks -> Market data -> Levels / Indicators -> Nifty regime -> Signal engine -> Risk manager -> Execution (paper)
                                      ^ News (optional)                                    |
                          Database (events, signals, orders, positions)  ->  Analytics  ->  Dashboard
```

The ADX, EMA-slope and volatility values are observe-only; they do not change signal eligibility, direction, or size. Existing scheduled-event and sudden-shock gates remain separate safeguards.

The modules only talk to each other through an in-process event bus. Design details: [modules.md](modules.md). The trading rules, with every threshold: [rules.md](rules.md).

## 2. What you need

| Item                                            | Why                                                                                                                           |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Node.js 20+ and npm                             | Runs the backend                                                                                                              |
| Docker                                          | Runs the PostgreSQL/TimescaleDB database                                                                                      |
| A Zerodha Kite Connect app (API key and secret) | Live market data and historical candles                                                                                       |
| Optional: Anthropic API key                     | News scoring. A Claude Pro subscription does **not** include API access; you need a billed API key from console.anthropic.com |
| Optional: DalalOS API key                       | The separate fundamental-analysis feature, not needed for trading                                                             |

Kite requires you to log in once **every trading day**; sessions expire.

## 3. One-time setup

All commands are run from the repository root unless noted.

**3.1 Install dependencies**

```bash
cd apps/backend
npm install
```

**3.2 Start the database**

```bash
docker compose -f infra/docker/compose.yaml up -d database
```

**3.3 Create your `.env`**

```bash
cp .env.example .env     # inside apps/backend
```

Edit `.env`. Never commit it (it is git-ignored) and never share it.

| Variable                          | Meaning                                                                                                                                                                                                                 |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `KITE_API_KEY`, `KITE_API_SECRET` | From your Kite Connect app. In the Kite developer console, the app's redirect URL must point to this backend's `/kite/callback`                                                                                         |
| `DATABASE_URL`                    | Postgres connection string. The example value matches the Docker database                                                                                                                                               |
| `MARKET_DATA_WATCHLIST`           | Comma-separated instruments to record **and** trade, as `NSE:SYMBOL`. **Must include `NSE:NIFTY 50`**, because the market regime is computed from it. Example: `NSE:NIFTY 50,NSE:RELIANCE,NSE:HDFCBANK,NSE:TCS,NSE:M&M` |
| `MARKET_DATA_STALE_SECONDS`       | A symbol with no tick for this long is marked stale (default 60)                                                                                                                                                        |
| `TRADING_ENABLED`                 | `true` turns the trading pipeline on. Default `false`: the app then only records data                                                                                                                                   |
| `TRADING_MODE`                    | `paper` (default). Anything else is refused                                                                                                                                                                             |
| `PRACTICE_MODE`                   | `on` also takes the simple practice trades (section 11). Default `off`; paper only                                                                                                                                      |
| `PICKS_TRADING`                   | `on` follows the chosen daily picks and trades them on paper ([picks.md](picks.md)). Default `off`; paper only                                                                                                          |
| `PICKS_NEWS_EXIT`                 | `on` closes a daily pick's paper trade on strong news against it. Default `off`: it is only noted                                                                                                                       |
| `ANTHROPIC_API_KEY`               | Optional. Enables news scoring                                                                                                                                                                                          |
| `ANTHROPIC_MODEL`                 | Optional. Overrides the default `claude-haiku-4-5`                                                                                                                                                                      |
| `LOG_LEVEL`                       | `debug`, `info`, `warn` or `error`                                                                                                                                                                                      |
| `EVENT_SPILL_DIR`                 | Fallback folder for events while the database is unreachable                                                                                                                                                            |

**3.4 Create the database tables**

```bash
npm run migrate
```

It applies every pending migration and is safe to run repeatedly.

**3.5 Check the code is healthy (optional but recommended)**

```bash
npm run check
```

This runs the type check, lint, all tests and the build.

## 4. Configuration files you must review

Thresholds live in `apps/backend/src/config/`. They are code, so change them with care and restart the app afterwards.

| File             | What to do                                                                                                                                                                                                                                                                                                                       |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `risk.ts`        | **Set your real numbers.** Capital, risk per trade (default 1%), max open positions (2), max trades per day (5), daily loss limit (2%), losing-streak limit (3), entry window, stop distance limits, minimum reward:risk. The shipped values are placeholders. **Only a human should edit this file; never loosen it casually.** |
| `instruments.ts` | The regime index and optional tick-size overrides. See the instrument master and previous-close fallback for tick sizes                                                                                                                                                                                                          |
| `rules.ts`       | Every strategy parameter (times, ORB size limits, volume ratios, RSI limits, ATR stop multiples). Change one thing at a time and judge it from the dashboard                                                                                                                                                                     |
| `costs.ts`       | Brokerage, STT, exchange, SEBI, stamp duty and GST rates used by analytics. **Verify against your broker's charges page**; add a new dated entry rather than editing old ones                                                                                                                                                    |
| `execution.ts`   | Entry order protection (0.1%), stop retries, paper slippage (1 tick), breakeven offset                                                                                                                                                                                                                                           |
| `news.ts`        | Poll interval, model settings, 90-minute decay, routine-filing keywords                                                                                                                                                                                                                                                          |
| `market.ts`      | Session times, candle settings, history sizes                                                                                                                                                                                                                                                                                    |

### Reference data

Maintain the versioned JSON files in `apps/backend/data-ref/` before starting
the trading pipeline. They are read once per process; restart after changes.
Invalid or missing files prevent the enabled pipeline from starting.

- `sectors.json` maps `NSE:SYMBOL` to a nonempty sector name. It overrides the
  Nifty 100 file's industry for a stock, so it **must use the same names**
  (e.g. `FINANCIAL SERVICES`, `INFORMATION TECHNOLOGY`); a different name such
  as `BANK` counts as a separate sector and the scanner warns. Each day the
  scanner's sector cap and the signal engine's same-sector filter (F6) use the
  universe file's industries with these overrides on top. A pick with no
  sector anywhere can only trade while nothing else is open, and the day start
  logs it.
- `groups.json` (optional) maps `NSE:SYMBOL` to a business group, for example
  `{"NSE:ADANIENT":"ADANI"}`. Stocks of one group move together on group news
  even across sectors, so the scanner picks at most `maxPerGroup` of them and
  only one can be open or waiting to fill at a time. The
  shipped file lists the Adani group's Nifty 100 stocks.
- `events.json` is an array such as
  `[{"name":"RBI policy","at":"2027-02-05T10:00:00+05:30","scope":"ALL"}]`.
  Use the `+05:30` offset. `ALL` (also the default when scope is omitted)
  pauses all symbols; `NSE:SYMBOL` pauses only that symbol. G7 blocks new
  entries in the 15 minutes up to and including the event, not after it.
  - Checked on 2026-12-24. It holds the last RBI policy date of 2026-27, from
    the [RBI schedule](https://www.rbi.org.in/Scripts/BS_PressReleaseDisplay.aspx?prid=62422);
    the schedule gives no time, 10:00 is RBI's usual one.
  - **Add yourself:** the Union Budget (usually 1 February, 11:00) once
    Parliament's dates are official, and the 2027-28 RBI dates, which RBI
    publishes around the end of March.
- `asm-gsm.json` holds the stocks under NSE surveillance (GSM, long-term and
  short-term ASM); the risk manager rejects them. The list changes almost
  daily, so refresh it **each morning before starting Aegis**, which reads it
  once at start: `npm run refdata:surveillance`. It downloads NSE's daily
  surveillance file; `asOf` is the date of that file, published in the evening
  for the next session. If the download fails, the old list stays.

- `ind_nifty100list.csv` is NSE's **Nifty 100 constituents file**, used by the
  stock scanner (section 5.5). Download it from niftyindices.com (Indices →
  Nifty 100 → constituents / "Index Constituent" CSV) and save it unchanged in
  `apps/backend/data-ref/`. NSE reviews the index every March and September;
  replace the file after each review. Its `Industry` column also gives every
  stock a sector for the per-sector cap and F6 (`sectors.json` entries win).
  Without the file the scanner falls back to `MARKET_DATA_WATCHLIST`, and the
  day start warns when the file is more than 200 days old.

The day-start logs and `system.alert` warn about missing sectors, stale or
future-dated ASM/GSM data, and no market-wide event in the next 30 days.
The previous trading day comes from freshly loaded Nifty daily history, including
exchange holidays. If history is unavailable, the system warns and falls back
to the previous weekday, which may also warn on an exchange holiday. These are
warnings, not trading blocks; review the data rather than relying on them as a
complete exchange calendar.

## 5. A trading day, step by step

**5.1 Before 09:15 IST**

1. Make sure Docker/Postgres is running (`docker ps`).
2. Start the backend:
   ```bash
   cd apps/backend
   npm run day
   ```
   It refreshes the ASM/GSM list, builds, updates the database tables, makes a
   new Daily Picks list before 09:05 ([picks.md](picks.md)) and runs
   Aegis on `http://127.0.0.1:3000`. The Mac stays awake (`caffeinate`) for as
   long as Aegis runs, and Aegis closes itself after the market does (5.3).
   Keep the lid open and the charger in: a closed lid still puts it to sleep.
3. Open `http://127.0.0.1:3000/kite/login` in a browser and log in to Zerodha. You are redirected back and see "Kite login completed. You can close this tab."

Logging in is what starts everything: the market-data collector begins recording ticks, and when its feed first reports _connected_ the trading day starts automatically (if `TRADING_ENABLED=true`). Starting the day means:

1. Start the risk manager and executor (recovering any open positions).
2. **Pick today's stocks** with the scanner (section 5.5), or resume today's
   saved picks after a restart.
3. Point the live feed at the picks, NIFTY 50 and any stock with an open
   position, and load their history (daily and intraday candles) from Kite.
4. Compute levels, seed the indicators and start the signal engine.
5. Load circuit limits, start the news poller, and schedule the 15:15
   square-off and the 15:30 wind-down.
6. If it is before 09:12, re-rank at 09:12 with the pre-open prices and switch
   stocks if the picks changed (always before the 09:15 open).

If you log in **after** 09:15, the partial candles are flagged incomplete and repaired from Kite history in the background. A time that has already passed (for example 15:15 when you log in at 15:20) is skipped, never fired late.

**5.2 During the session (09:15 to 15:30)**

You do not need to do anything. The system:

- looks for entries from 09:45 (ORB from 09:30) until 14:30–14:45;
- avoids 12:00–13:00;
- exits everything at **15:15** and checks the account is flat five minutes later.

Watch `/health` (see section 6) and the logs.

**5.3 After 15:30**

The trading day ends: the system writes the last events, repairs missing candles, runs the analytics ETL and replays the day for every config.

Started with `npm run day`, Aegis closes as soon as that is done, at 17:30 at the latest, and the Mac may sleep again. If the replays are cut off at 17:30, run `npm run sim:nightly`. Times are in `src/config/dayWindow.ts`. Swing picks that are still held are saved and go on at the next start.

- To look at the dashboard (section 7) or the picks screen in the evening, run `npm run start:prod`, without logging in to Kite. It stays open until you press Ctrl+C.
- `npm run picks`, `npm run swing` and the simulator commands do not need Aegis; only the database must run.
- After 15:30 a Kite login no longer starts a trading day, however Aegis was started.

**5.4 Next morning**

Run `npm run day` and log in at `/kite/login` (Kite sessions expire daily). A
backend left running with `start:prod` starts the new day by itself once the
feed connects, from 07:00 on, not during the night.

**5.5 Stock selection (scanner)**

Each morning the scanner searches a **universe** and picks the day's stocks.
Settings are in `src/config/scanner.ts`:

| Setting        | Default                                                               | Meaning                                                                                                                                              |
| -------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `universe`     | `NIFTY100`                                                            | `NIFTY100` (from `data-ref/ind_nifty100list.csv`) or `FNO` (stocks with futures, from the Kite instrument list; trading is still cash intraday only) |
| `topN`         | 20                                                                    | Stocks picked per day                                                                                                                                |
| `maxPerSector` | 3                                                                     | At most this many picks per sector                                                                                                                   |
| `maxPerGroup`  | 2                                                                     | At most this many picks per business group (`data-ref/groups.json`)                                                                                  |
| `preOpenAt`    | 09:12                                                                 | When pre-open prices are read                                                                                                                        |
| `filters`      | price ≥ ₹100, average range ≥ 1%, gap ≤ 5%, and the cost checks below | Hard filters                                                                                                                                         |
| `weights`      | rel. volume 0.35, gap 0.25, range 0.20, news 0.20                     | Ranking score                                                                                                                                        |
| `enabled`      | true                                                                  | `false` trades `MARKET_DATA_WATCHLIST` every day                                                                                                     |

1. **Pre-market** (at day start): daily candles for the universe are refreshed
   (only missing days; the first day takes about a minute). Stocks in ASM/GSM,
   priced under ₹100, moving under 1% a day, or with under 10 days of history
   are dropped. The rest are ranked by previous-day relative volume, average
   daily range and news.
2. **Pre-open** (09:12): one Kite quote call adds the pre-open gap and order
   imbalance; gaps above 5% are dropped as event moves. The top 20 are picked,
   at most 3 per sector and 2 per business group.
3. Only the picks can open new trades. Picking more stocks gives the setups
   more chances; it does not raise risk, because `maxOpenPositions` and
   `maxTradesPerDay` in `config/risk.ts` still cap what is traded. Picks are stored in the `watchlist`
   table with every stock's score and the reason any stock was excluded or
   skipped.

The scanner also skips stocks that cannot pay for a trade or whose prices are
unreliable that day:

- **Average range too small:** below 2x the smallest target the risk limits
  allow (about 2.1% a day at current charges).
- **Not moving every day** (`dailyMovers` in `config/rules.ts`, off): on at least 8 of
  the last 10 days the stock must have ranged 1.5% or more and traded Rs 100 crore
  or more. The average-range rule above can be passed by a few wild days.
- **Price step too big:** one price step is wider than the spread limit in
  `risk.ts`, for example a Rs 5 step on a Rs 2,735 stock.
- **Split, bonus or similar today:** from NSE's corporate-actions feed. If the
  feed is unavailable the scan goes on and warns.
- **History not adjusted:** the stored last close differs from the exchange's by
  more than 5%.

The reason is saved with each skipped stock.

If the universe cannot be loaded, the scan fails, or the scanner is disabled,
the day trades `MARKET_DATA_WATCHLIST` instead and says so in the logs and
`system.alert`. Check the picks with:

```sql
SELECT symbol, stage, rank, round(score, 3) AS score, selected,
       excluded_reason, skipped_reason
FROM watchlist WHERE trade_date = current_date ORDER BY selected DESC, rank;
```

**Searching and watching more stocks (both off).** Two switches in
`src/config/scanner.ts`; change one, rebuild and restart outside 09:15–15:30:

| Switch               | When on                                                                                                                                               |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `widerPool.enabled`  | Searches the 200 most-traded stocks (20-day average of price × volume) of the Nifty 500 instead of `universe`. Needs `data-ref/ind_nifty500list.csv`. |
| `widerWatch.enabled` | Picks 40 stocks a day instead of `topN` (20). The sector and group caps still apply, so fewer may be picked.                                          |

- With `widerPool` on, the first scan downloads daily candles for all 500 stocks,
  about 3 minutes at Kite's limit. Log in by 09:00. Later days fetch only the
  missing days, still one request per stock.
- Watching 40 stocks loads history for 20 more, about 1 second each.
- News is read only for the 200 stocks kept, not the whole index.
- Old recordings hold only the stocks watched on that day, so these two switches
  cannot be judged by replaying them. Use `scanner:scorecard` and paper days.

**Were they the right stocks?** The next morning, once the day's daily candles
are stored, compare the picks with how every stock in the universe moved:

```bash
npm run scanner:scorecard -- --date 2026-12-22
npm run scanner:scorecard -- --from 2026-12-15 --to 2026-12-31
```

It ranks the universe by the size of each stock's move (open to close, in
14-day ATRs, and whether it moved with Nifty). It then shows how many picks were
among the day's top movers against what random picks would get, why each big
mover was or was not picked, and how well each scanner factor (score, relative
volume, gap, range, news) lined up with the moves. Over many days, a factor with
a correlation near 0 or below is not helping and its weight is worth
reconsidering. It only reads the database.

## 6. Checking that it is healthy

**`GET http://127.0.0.1:3000/health`**

```json
{
  "trading": { "enabled": true, "mode": "paper", "running": true,
               "killSwitch": false, "openPositions": 0,
               "watchlist": ["NSE:NIFTY 50", "NSE:TCS"], "events": { ... } },
  "feed": { "status": "connected", "live": true }
}
```

| Field                | Healthy value                                                                             |
| -------------------- | ----------------------------------------------------------------------------------------- |
| `trading.enabled`    | `true` (otherwise the pipeline is off)                                                    |
| `trading.running`    | `true` from login until 15:30                                                             |
| `trading.killSwitch` | `false`. `true` means the day's trading is blocked, see section 9                         |
| `feed.live`          | `true`. `false` means at least one symbol is stale or the feed is disconnected            |
| `trading.events`     | Event-logger counters. Watch for `dropped` rising, which means the database is struggling |

Other useful pages:

| URL                                                    | What it shows                                    |
| ------------------------------------------------------ | ------------------------------------------------ |
| `/market-data/status`                                  | Collector status, per-symbol freshness, last gap |
| `/chart/index.html`                                    | Live candle chart from your recorded ticks       |
| `/market-data/candles?instrument=NSE:TCS&timeframe=5m` | Today's candles as JSON                          |

The chart, trading analytics and Market Desk pages include navigation links to
one another. Market Desk is a separate read-only React application: after
installing its dependencies, run `npm run dev -- --port 5173 --strictPort` in
`apps/frontend` and keep the backend running. The links assume Market Desk is
at `http://127.0.0.1:5173/`; if you use another port, open its Vite URL directly.

Look at the backend logs too. Lines are structured JSON and always carry the mode. Warnings and errors that mention circuit limits, the feed, or "square-off" deserve attention.

## 7. Reading the results

### Why a stock did or did not trade (Market Desk)

On the Market Desk (`apps/frontend`, `npm run dev`, then `http://127.0.0.1:5173`), select a stock. Under its chart, **Decision context** tells that stock's day:

- **Funnel:** how many 5-minute checks got past each stage (gates, regime, direction, setup, signal, risk, entry, exit). The stage where the count drops to 0 is highlighted: "Stopped at: Setup fired" means no setup ever fired.
- **Timeline:** why it was picked, regime and direction changes, each check's conclusion in plain words ("No setup: Level breakout – breakout volume too low"), near misses, signals, risk decisions (each failed check named), entries, stop moves, exits with P&L and R, and news. Identical checks in a row merge into one line ("09:30–09:40 … ×3"); click it for the latest values.
- **Near miss:** a setup whose rules were all checked and exactly one failed. A setup that stopped early (outside its window, CPR day type, no pullback yet) is shown as a check, never as a near miss.
- **Chart markers:** direction change, near miss, signal (red when risk rejected it), entry, exit, stop moved and news, plus the opening-range box, the lunch band, and entry/stop/target lines while a position is open. Click a marker to find its row, or a row to highlight its marker.
- **Other days:** pick a date to read an earlier day's timeline. The chart shows today only, so its markers appear only for today.

It refreshes every 30 seconds and only reads the database (`GET /api/analytics/timeline?symbol=NSE:TMCV&date=YYYY-MM-DD`).

### Trading analytics

Open **`http://127.0.0.1:3000/chart/dashboard.html`**.

- **Filters:** mode (use `paper`), date range, symbol, setup. Press _Apply_.
- **Rebuild day:** pick a date and press _Rebuild day_ to recompute that day's analytics (also available as `POST /api/analytics/etl?date=YYYY-MM-DD&mode=paper`). It is safe to repeat.
- **KPI cards:** the main ones:

| Metric             | How to read it                                                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| **Trades**         | Sample size. Under 30 is flagged "low sample"; treat everything else as noise                                             |
| **Expectancy (R)** | Average result per trade in units of the risk taken, **after costs**. This is the number that matters. It must be above 0 |
| **Win rate**       | How often trades make money. Meaningless without avg win/loss R                                                           |
| **Profit factor**  | Total wins ÷ total losses. Above ~1.3 is healthy; below 1 loses money                                                     |
| **Cost drag**      | Share of the gross edge eaten by costs                                                                                    |
| **Slippage**       | Cost of fills being worse than planned                                                                                    |
| **Max drawdown**   | Worst fall from a peak, in rupees and %                                                                                   |
| **Losing streak**  | Longest run of losing trades. Be ready for it                                                                             |

- **Equity curve:** cumulative daily result from your starting capital.
- **Breakdown:** pick a dimension (setup, symbol, time bucket, weekday, regime, with/against the market, news bucket, exit reason, side). Groups with a `*` have too few trades to trust. Use this to find which setups, times and stocks make or lose money.
- **Trades table:** each trade with R, net P&L, and **MAE/MFE** (worst and best move during the trade in R). Many winners with MAE near −0.9 mean stops barely survive; many losers with MFE ≥ 1 mean trades were profitable before reversing.

JSON for the same data: `GET /api/analytics/summary`, `/equity`, `/breakdown?by=setup`, `/trades` (all accept `mode`, `from`, `to`, `symbol`, `setup`).

How to use it: run for several weeks, then ask which setups and conditions have positive expectancy over enough trades. Change **one** parameter at a time in `rules.ts` and compare. Do not tune on a handful of trades.

## 8. How a trade is decided

Rules are checked top to bottom on every closed 5m candle; any layer can stop the process. The IDs below appear in the logs and stored rule results.

| Layer           | Question                            | Examples                                                                            |
| --------------- | ----------------------------------- | ----------------------------------------------------------------------------------- |
| 0 Global gates  | Can we trade now at all?            | Time windows, kill switch, feed healthy, scheduled events, Nifty shock pause        |
| 1 Market regime | Which direction does Nifty allow?   | Trend up/down/sideways from Nifty VWAP and EMAs; sideways halves size               |
| 2 Stock bias    | Long, short or none for this stock? | Daily trend and 15m structure                                                       |
| 3 Setup         | Is there an entry?                  | ORB, LEVEL_BREAKOUT, VWAP_PULLBACK                                                  |
| 4 Filters       | Is it confirmed?                    | Volume ratio, RSI, room to the next level, news, liquidity, sector, cooldown, spike |
| 5 Stop          | Where is the stop?                  | Structure stop, bounded by ATR                                                      |
| 6 Target        | Where is the profit?                | Next level or 2R; T1 takes half and moves the stop to breakeven plus costs          |

Then the **Risk Manager** runs its own checks (daily loss, max trades, max open positions, one position per symbol, loss streak, time window, stop on the correct side and within distance limits, reward:risk, price sanity versus the last price, spread, circuit proximity, ASM/GSM, adverse high-impact news, signal freshness, cooldown, feed health) and sizes the position so that the stop-out loss equals the risk per trade, capped by position value, margin and the capital still free. Every check is logged with the reason.

It also protects the portfolio as a whole. Open positions and entries waiting to fill both count:

- **Capital left** (`CAPITAL_AVAILABLE`): a trade is sized from your capital less today's loss and the full value of the other trades. Leverage and today's profit are not used.
- **Related stocks** (`SECTOR_LIMIT`): one position per sector and per business group. A stock with an unknown sector cannot join another position.
- **All stops together** (`TOTAL_OPEN_RISK`): today's realized loss plus the loss if every stop is hit must stay within `dailyLossLimitPct`. Charges, and prices jumping past a stop, come on top.

**Execution then manages the trade** (priority order): protective stop at the broker → 15:15 square-off → kill switch → T1 partial and breakeven → T2 → exit if a 5m candle closes beyond VWAP against the trade → time stop → adverse high-impact news.

Full detail and worked examples: [rules.md](rules.md).

## 9. Safety features

- **Paper only.** The app refuses to start in `live` mode. Live also needs `CONFIRM_LIVE=yes` and a broker that does not exist yet.
- **No order without an approved risk decision.** Only the execution module can place orders, and only through one gated, idempotent, rate-limited gateway (enforced by lint rules and tests).
- **Protective stop always.** If a stop cannot be placed after retries, the position is closed at market and a critical alert is raised.
- **Kill switch.** It trips on: daily loss limit, losing-streak limit, repeated broker rejections, and the feed being down for 60 seconds with open positions. When tripped, pending entries are cancelled, open positions are exited, and no new trades are approved for the day. It is saved to the database, so a restart does not reset it; only a new trading date does. The daily loss and the losing streak count closed trades after charges, so a ₹20 profit that cost ₹135 in charges is a loss. A restart keeps the day's loss. There is **no off switch** in code. There is no manual kill-switch button yet; to stop trading, stop the backend.
- **Fail closed.** Missing data (for example no circuit limits for a symbol) means rejection, not guessing.
- **News never trades.** It can only block or exit trades.
- **Announcement text is data.** It is delimited and never followed as instructions.
- **Secrets.** Keys come only from `.env`, are redacted from logs, and are never sent to the model.

## 10. News scoring (optional)

With `ANTHROPIC_API_KEY` set, the system polls NSE corporate announcements every ~2.5 minutes (08:30–15:30), skips routine filings and companies outside the day's universe (the Nifty 100, plus picks, open positions and `MARKET_DATA_WATCHLIST`), and asks Claude to classify each announcement (category, sentiment, impact, confidence). Scores fade with a 90-minute half-life and feed the scanner's news factor, the news filter, the high-impact-news risk check and the exit-on-adverse-news rule.

- **Source:** NSE's announcements RSS on its archive host (`newsConfig.source: 'NSE_RSS'`, the default). It needs no cookies; the `www.nseindia.com` API (`'NSE_API'`) answers many connections with HTTP 403 or times out. The RSS names the company rather than the symbol, so announcements are matched by company name using the Nifty 100 file's names.
- **Cost:** matching the whole universe means more announcements reach Claude than with the watchlist alone, typically a few dozen a day after routine filings are skipped.
- **If the feed fails 3 polls in a row** (about 7.5 minutes; `outageAfterFailures`), an error alert says the news feed is down and that the news checks cannot block anything until it recovers; a second alert says when it is back. Trading continues on technicals alone in the meantime.
- If Claude is unavailable, you get a neutral score and trading continues.
- An answer that is only too long is trimmed and kept. An invalid one is retried once; the log line `LLM returned an invalid news score` gives the `reason`. If the retry fails too, the announcement counts as neutral, so the news checks cannot block a trade on it.
- Scores and raw model output are saved (`news_scores`) for audit.
- Without a key, news is neutral and a warning is logged at startup.
- **Check quality:** `npm run news:eval` scores a small built-in test set with the real model and prints accuracy. The shipped 24 cases are starters; replace them with about 50 real, hand-labelled announcements in `src/news/evalSet.ts` before trusting the numbers. Each run costs one API call per case.
- To check the feed from your machine: `curl -s -m 15 -A "Mozilla/5.0" https://nsearchives.nseindia.com/content/RSS/Online_announcements.xml | head -c 500` should print RSS starting with `<rss`.

## 11. Replay: re-running a recorded day

Rebuilds candles for one instrument and day from the stored ticks, to verify the pipeline:

```bash
npm run replay -- --instrument NSE:TCS --date 2026-12-17 --twice
```

`--twice` runs it twice and requires identical output (determinism check). Other options: `--out file.json`, `--reference-url http://127.0.0.1:3000` (compare with Kite's candles for today), `--volume-tolerance 1`.

### Simulator: what would the system have traded?

The simulator replays days through the whole system (candles, indicators, signals, risk, paper fills, exits) in memory. It opens the database read-only and never contacts Kite.

#### Test a setup on screen

```bash
cd apps/backend && npm run sim                     # terminal 1
cd apps/simulator && npm install && npm run dev    # terminal 2, then open http://127.0.0.1:5174
```

1. Pick the days and stocks.
2. Load a setup or change switches and settings (targets, stops, volume ratios, exits and so on). An empty box keeps the current rule.
3. Choose what to compare with (default: the current rules) and press **Run**.

You get the profit after charges, net R, every trade, why trades closed, why signals were rejected, and the rules that stopped entries most. Over several days you also get a running total. A test changes nothing in `rules.ts`, in paper trading or in the database. The limits in `risk.ts` always apply and are shown for information only.

**Save** keeps a setup in this browser. **Download as config file** gives a file for `configs/`; once there, `sim:compare` and the nightly comparison use it too.

News is not replayed, so news settings are not on the screen. The **Watch a day** tab is the step-by-step replay with the full log.

**Days without recorded ticks.** The screen has recorded days and candle days:

| Days                  | From                                              | How exact                                                                                                          |
| --------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Recorded by Aegis     | `market_ticks`, for days the app was running      | Real ticks, spread and depth                                                                                       |
| Candle files, history | `data/sim-candles/*.json.gz`, table `sim_candles` | Price moves inside each minute, the spread (one price step) and depth are assumed, so real results are a bit worse |

To download 1-minute candles, stop Aegis first (it needs its own Kite login), then:

```bash
npm run sim:download -- --symbol NSE:TCS --symbol NSE:INFY --days 90
npm run sim:download      # later: the same stocks again, with the newest days
```

#### Six months from your own database

This keeps downloaded history in the table `sim_candles`, which only the simulator uses. Live and paper records are not touched. Stop Aegis before the download.

```bash
npm run migrate                                                # once: creates the table
npm run history:download                                       # 20 stocks and Nifty, last 6 months
npm run history:test                                           # replay them with the rules as they are now
npm run history:test -- --with scoring --config bigger-moves   # replay with a config
```

- **Download.** Prints a link to log in to Kite. Each stock is saved when it is complete, so you can stop with Ctrl+C and run the same command again: it goes on with what is missing. Run it again later to add new days. `--months 3` and `--symbol NSE:TCS` change the range and the stocks. The 20 stocks and how they were picked are in `src/config/simulator.ts` (`history`).
- **A fair pool for `dailyMovers`.** The 20 stocks were picked because they move and trade a lot, so this rule removes few of them. To test it, add stocks picked by turnover only: 20 more of the most-traded ones before 24 June 2026. The rule itself only looks at days before each trading day.

  ```bash
  npm run history:download -- $(printf -- '--symbol NSE:%s ' HDFCBANK RELIANCE ICICIBANK BHARTIARTL SBIN AXISBANK LT WOCKPHARMA GROWW TEJASNET SUZLON ADANIENT POWERINDIA NATIONALUM DIXON TATASTEEL WIPRO DATAPATTNS MEESHO FEDERALBNK)
  ```

- **Test.** Prints a line for each signal, each check that refused it, each fill, stop move and exit, and the result after charges. Then a table by month. The same lines are saved in `logs/sim/history-test_<time>.log`.
- **Fewer days.** `--date 2026-11-12`, or `--from` and `--to`. `--refused` also shows setups that were dropped before they became a signal. Several `--config` give one run each.
- **On the screen.** The same days are on the simulator screen under **History in the database**. **Watch a day** there shows the complete log of one day.

```
=== 2026-10-30 (day 11 of 11) bigger-moves + scoring ===
  12:00  SIGNAL     BAJFINANCE   BUY VWAP_PULLBACK: entry 941.55, stop 934.55 (0.74%), target 958.3 (1.78%)
  12:00  ACCEPTED   BAJFINANCE   all 28 risk checks passed, 26 shares
  12:04  BOUGHT     BAJFINANCE   26 shares at 942.30
  15:15  SOLD       BAJFINANCE   at 939.05, Closed at 15:15. Gross -₹84.50 - charges ₹25.97 = net -₹110.47 (-0.61R)
```

With `--config morning-plan`, each day starts with the list: a `PLAN` line per stock before the open and a `PLAN 09:30` line with the final levels. Add `--refused` to see breaks that were not confirmed. With `--config plan-by-profit` a `RANK` table comes first: price, targets, move, quantity, planned profit, and who is a pick, a reserve or rejected.

These are candle days, so they are as exact as the second row of the table above.

#### From the command line

```bash
npm run sim                                                   # API on 127.0.0.1:3100
npm run sim -- --date 2026-12-22 --symbol NSE:HAL             # one run, prints the report
npm run sim -- --date 2026-12-22 --symbol NSE:HAL --experiment orbTrendGate
```

The report shows the funnel (where trades stop), the rules that block most, and near misses: evaluations where a fully checked setup failed exactly one rule. A setup that stopped early (for example at `A_DAYTYPE` or `C3`) is counted as a blocker, never as a near miss, because its later rules were not checked.

`--set key=number` changes a numeric threshold for that run only. `--experiment name` switches on a named experiment:

| Experiment          | What it changes                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `orbTrendGate`      | ORB may run on a CPR "range-likely" day when Nifty's regime is a trend in the trade's direction (`orb.dayTypeGate: 'CPR_OR_TREND'`).                                                                                                                                                                                                                                             |
| `volByTimeOfDay`    | The volume rules (A4, B5, C4, C6) compare each candle with the usual volume of its time slot (the median of the last 10 sessions, e.g. all 11:40 candles) instead of the previous 20 candles, which read low all morning because volume falls from the open to about 13:00 (`volume.basis: 'TIME_OF_DAY'`). A slot with fewer than 5 sessions falls back to the 20-candle ratio. |
| `orbLite`           | ORB as commonly traded: no stock-direction match (A1) and no CPR day-type gate. A stock without a direction may trade the side its price breaks out of the opening range, if the Nifty regime allows that side; a stock whose own direction points the other way is still skipped (`orb.requireBias: false`, `orb.dayTypeGate: 'OFF'`).                                          |
| `sidewaysAllSetups` | On a SIDEWAYS Nifty, ORB and level breakouts may run too, not only pullbacks, still at the sideways half size (`regime.sidewaysSetups: 'ALL'`). ORB-lite needs this to run on sideways days.                                                                                                                                                                                     |
| `scoring`           | Confirmations cost penalty points instead of blocking the trade; see [Penalty scoring](#penalty-scoring) (`scoring.mode: 'ON'`).                                                                                                                                                                                                                                                 |

| Experiment    | What it changes                                                                                                                                                        |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dayRank`     | Ranks the watched stocks at 09:45 and every 30 minutes; only the first 10 may open a trade (`dayRank.enabled`).                                                        |
| `roomCheck`   | Skips a trade without enough real room to move (`room.enabled`).                                                                                                       |
| `minProfit`   | Skips a trade whose planned profit after charges and slippage is under ₹200 (`plannedProfit.enabled`).                                                                 |
| `biggerMoves` | Setups on 15-minute candles, a 5-minute candle times the entry, stop beyond the 15-minute swing, one target at R1 to R3 or S1 to S3 (`docs/rules.md` section 8.3).     |
| `costFilter`  | Skips a trade whose target gain is under 3 times its full cost: charges, GST and slippage (`docs/rules.md` section 7.1).                                               |
| `atrPlan`     | Stop and target from the 5-minute and 15-minute ATR, never closer than the charges allow (`docs/rules.md` section 8.4).                                                |
| `dailyMovers` | Watches only stocks that ranged 1.5% or more with ₹100 crore or more traded on at least 8 of the last 10 days. The replay leaves the others out, as the scanner would. |
| `morningPlan` | 10 stocks with a level, stop and target ready before the open; only the first 3 that break with volume and Nifty behind them are traded (`docs/rules.md` section 8.5). |
| `planByProfit` | The morning plan as a table ranked by planned profit: the best 3 trade, the rest are reserves from 11:00 (`docs/rules.md` section 8.6). |
| `planByExpected` | The same table ranked by each stock's own past breaks. |
| `planByScanner` | The same table in the scanner's order, for comparison. |
| `nextLevel`   | With `biggerMoves`: when a level breaks on strong volume, the stop moves up behind it and the target moves to the next level (`docs/rules.md` section 10.2).           |
| `volumeExit`  | Closes a trade when a heavy 5-minute candle closes against it (`docs/rules.md` section 10.2).                                                                          |

The three are explained in `docs/rules.md` section 7.1. Experiments are off in `config/rules.ts`.

**The scanner's filters apply in replays too** (`simulatorConfig.applyScannerFilters`): a recorded stock that the live scanner would refuse, for example because it usually moves too little in a day, is not traded. The filters use only daily candles from before that day. Results stored before this change included such stocks, so do not compare them with new ones; rerun the days with `npm run sim:nightly -- --date YYYY-MM-DD`.

**Volume ratios in rule details.** Every volume rule shows both measures, for example `volume ratio 0.71 >= 1.2 [0.71x last 20 candles; 1.50x usual for 11:40 (10 sessions)]`: the first number is the one the rule used. C6 (pullback trigger) lists its three parts, for example `candle red: ok; close 5342.5 below previous low 5341: FAIL; volume ratio 1.41 >= 1.2: ok`.

**History for the time-of-day baseline.** Each morning the day's picks get 10 earlier sessions of 5m/15m candles (one Kite request per stock, as before). After the close, stocks recorded in the last week are topped up the same way, so earlier days can be replayed with `volByTimeOfDay`. Until a stock has 5 stored sessions, its time-of-day ratio is `n/a` and the rule falls back to the 20-candle ratio. A SIDEWAYS regime still allows only the pullback setup.

### Penalty scoring

Under the live rules every confirmation must pass, so one weak point drops a trade. With scoring, each weak point adds penalty points instead:

| Group    | Warning sign (rules)                                              | Points | Group limit |
| -------- | ----------------------------------------------------------------- | ------ | ----------- |
| Trend    | Nifty sideways, or trending against a high-impact news trade      | 15     | 25          |
|          | Stock has no direction (A1, B1, C1)                               | 15     |             |
|          | Wrong side of VWAP, or VWAP/EMAs not aligned (A5, B7)             | 10     |             |
| Volume   | Breakout or trigger volume below the rule (A4, B5, C6)            | 15     | 25          |
|          | The same, below half of what the rule asks                        | 25     |             |
|          | Pullback volume high (C4)                                         | 10     |             |
| Extended | RSI stretched, far from VWAP, far past the range (A6, C7, F1, F3) | 10     | 20          |
| Day type | CPR says range day (A_DAYTYPE)                                    | 10     |             |
| Candle   | Small breakout candle body (B6)                                   | 10     |             |

- **Total:** below 20 trades at full size, 20 to 39 at half size, 40 or more is skipped. The size is never larger than the regime allows, so a sideways day stays at half size.
- **Group limits** stop one fact from counting several times: a weak trend shows up in the Nifty, the stock direction and VWAP together, but costs at most 25.
- **Always pass/fail:** all gates, the event that defines a setup (the close beyond the range or level; the trend, pullback and trigger candle), gap and range size, stop width, room to the next level, news, sector, cooldown, spike candles, and all of `risk.ts`. Trades against the Nifty trend (except on high-impact news) or against the stock's own direction are never taken.
- With scoring on, all setups may run on a sideways day, for either side if the stock has no direction. If several fire, the one with the fewest points trades.

`scoring.mode` in `config/rules.ts` is `SHADOW`: the live rules still decide, and each check where a setup fired under scoring also stores a `SCORE_SHADOW` row with the points and what scoring would have done. The Decision context panel shows it as "Score (information only)". `OFF` stops recording it. The points and limits are starting guesses: change them for a replay with `overrides`, for example `"scoring.skipAt": 35`.

```sql
SELECT ts AT TIME ZONE 'Asia/Kolkata' AS time, symbol, r->>'detail' AS score
FROM rule_evaluations, jsonb_array_elements(results) r
WHERE mode = 'paper' AND r->>'id' = 'SCORE_SHADOW'
ORDER BY ts DESC LIMIT 50;
```

### Practice mode

The rule set trades very rarely. Practice mode adds two simple entries (a gap that keeps going, and a break of the first 30 minutes' range, both with Nifty) so there are paper trades to watch. Expect it to **lose a little on paper**: in a replay of 24 September to 23 December 2026 with 10 stocks it made 82 trades on 49 of 61 days, half of them winners, for ₹905 before and −₹3,336 after charges.

- **On:** set `PRACTICE_MODE=on` in `apps/backend/.env` and restart. **Off:** `PRACTICE_MODE=off` and restart.
- It works only with `TRADING_MODE=paper`; with any other mode the app refuses to start.
- All gates and `risk.ts` limits apply. Its trades appear as `PRACTICE_GAP` and `PRACTICE_ORB`, so filter the analytics by setup to keep them apart from the rule set's own trades.
- Replay it on recorded days with `npm run sim:compare -- --config practice`. The baseline there is always the rule set without practice.

Do not use these entries with real money unless they show a net profit over at least 250 trades. The exact rules are in `docs/rules.md` section 6.5.

### Rule configurations (configs/\*.json)

A configuration is a file in `apps/backend/configs/`: a name, a description, experiments and numeric overrides. It changes nothing live, and `risk.ts` can never be overridden. Twenty-two ship with the code:

| Config                | Tests                                                                                                |
| --------------------- | ---------------------------------------------------------------------------------------------------- |
| `volume-time-of-day`  | `volByTimeOfDay`                                                                                     |
| `sideways-breakouts`  | `sidewaysAllSetups`                                                                                  |
| `orb-lite`            | `orbLite` + `sidewaysAllSetups` (compare with `sideways-breakouts` to see what ORB-lite itself adds) |
| `combined`            | the three above                                                                                      |
| `scoring`             | `scoring` alone                                                                                      |
| `practice`            | `practice` alone: what `PRACTICE_MODE=on` trades                                                     |
| `day-rank`            | `dayRank` alone (needs days with more than 10 stocks)                                                |
| `room-check`          | `roomCheck` alone                                                                                    |
| `min-profit`          | `minProfit` alone                                                                                    |
| `bigger-moves`        | `biggerMoves` alone                                                                                  |
| `cost-filter-3`       | `costFilter` alone: target at least 3 times the full cost                                            |
| `cost-filter-4`       | `costFilter` at 4 times                                                                              |
| `atr-plan`            | `atrPlan` alone                                                                                      |
| `daily-movers`        | `dailyMovers` alone                                                                                  |
| `cost-atr-movers`     | `costFilter` (3 times), `atrPlan` and `dailyMovers` together                                         |
| `morning-plan`        | `morningPlan` alone                                                                                  |
| `morning-plan-movers` | `morningPlan` and `dailyMovers`                                                                      |
| `plan-by-profit`      | `planByProfit` (switches `morningPlan` on too)                                                       |
| `plan-by-expected`    | `planByExpected` (switches `morningPlan` on too)                                                     |
| `plan-by-scanner`     | `planByScanner` (switches `morningPlan` on too)                                                      |
| `next-level`          | `biggerMoves` and `nextLevel`                                                                        |
| `volume-exit`         | `biggerMoves` and `volumeExit`                                                                       |

```bash
npm run sim:compare -- --all-configs --date 2026-12-23
npm run sim:compare -- --config orb-lite --config sideways-breakouts --from 2026-12-21
```

Keep 2–4 configs at a time and decide them before looking at results: with many configs, one always wins by luck. Choose on some days, confirm on later ones.

### Nightly comparison and running scorecard

After each full session (not after a mid-session stop) the app replays the day for the live rules and every config, in the background, and stores one row per config in `config_scorecards` (`simulatorConfig.nightly.enabled`). The log says "Nightly comparison finished" with each config's trades and net R. Stopping the app cancels it; run it by hand with `npm run sim:nightly [-- --date YYYY-MM-DD]`, for example for an earlier day or after editing a config.

```bash
npm run sim:scorecard                       # every stored day
npm run sim:scorecard -- --from 2026-12-21
```

It prints a day-by-config matrix of trades and net R, then the totals per config (trades, win %, gross, charges, net ₹, net R, worst drawdown). Keep a config only if it beats the baseline on net R over many days, including range days, and then run it in paper mode before anything else.

### Comparing an experiment over many days

```bash
npm run sim:compare -- --experiment orbTrendGate
npm run sim:compare -- --experiment orbTrendGate --from 2026-12-17 --to 2026-12-31 --out compare.json
```

Runs every recorded day (or `--date`, `--from`/`--to`, `--symbol`) once with the live rules and once per experiment, then prints signals, trades, win rate, gross and net P&L after charges, net R and the worst drawdown. It also lists every signal the risk manager rejected, with each failed check. All stocks with recorded ticks that day are simulated, so results can differ from the day's real picks. Days without Nifty ticks are skipped.

For each day the output also says:

- which stocks the scanner's filters left out, and why. "average range 1.61% below 2x the smallest target (1.06%)" means the stock usually moves less in a day than a trade needs to pay its charges;
- under each run, why its checks gave no signal (one check per stock and 5-minute candle). A run with exactly the same reasons as the first one has no such line.

**When the live rules give no signals**, rules that only refuse signals (`day-rank`, `room-check`, `min-profit`) have nothing to act on, so every run shows 0. `--with NAME` switches an experiment on in every run, the baseline included, so there is something to compare:

```bash
npm run sim:compare -- --with scoring --config room-check --config min-profit
```

Recorded days are kept in memory in a compact form, one day at a time, so a day with over 500,000 ticks fits in Node's default memory.

Turn an experiment on in `config/rules.ts` only if it beats the baseline on net R over many days, including range days. Then run it in paper mode for a few weeks before anything else.

## 12. Command and endpoint reference

Run npm commands in `apps/backend`.

| Command                                   | Purpose                                |
| ----------------------------------------- | -------------------------------------- |
| `npm run day`                             | Run one trading day, then close (5.1)  |
| `npm run start:dev`                       | Run with auto-reload                   |
| `npm run build` then `npm run start:prod` | Production-style run                   |
| `npm run migrate`                         | Apply database migrations              |
| `npm run check`                           | Typecheck + lint + tests + e2e + build |
| `npm test`                                | Unit tests only                        |
| `npm run replay -- ...`                   | Replay a recorded day (section 11)     |
| `npm run sim -- ...`                      | Simulate a recorded day (section 11)   |
| `npm run sim:download -- ...`             | Candles for the simulator (section 11) |
| `npm run sim:compare -- ...`              | Compare rules over days (section 11)   |
| `npm run history:download`                | 6 months of candles into the database  |
| `npm run history:test -- ...`             | Replay them with a readable log (11)   |
| `npm run sim:nightly -- ...`              | Replay a day for every config (11)     |
| `npm run sim:scorecard -- ...`            | Running totals per config (11)         |
| `npm run scanner:scorecard -- ...`        | Check the scanner's picks (5.5)        |
| `npm run news:eval`                       | Measure news-scoring accuracy          |
| `npm run refdata:surveillance`            | Refresh the ASM/GSM list (section 4)   |
| `npm run research:in-play`                | Test plan 1, stop Aegis first          |
| `npm run research:slippage`               | Test plan 2, reads recorded ticks      |

| Endpoint                                                 | Purpose                                                |
| -------------------------------------------------------- | ------------------------------------------------------ | --------- | ------- | -------------- |
| `GET /kite/login`                                        | Start the daily Kite login                             |
| `GET /health`                                            | Trading and feed health                                |
| `GET /market-data/status`, `/candles`, `/ltp`, `/stream` | Market data                                            |
| `GET /api/analytics/summary                              | equity                                                 | breakdown | trades` | Analytics JSON |
| `POST /api/analytics/etl?date=&mode=`                    | Rebuild one day                                        |
| `GET /api/analytics/timeline?symbol=&date=`              | One stock's decision timeline (Market Desk)            |
| `GET /chart/index.html`, `/chart/dashboard.html`         | Chart and dashboard                                    |
| `GET /fundamental-analysis/:symbol`                      | Separate fundamentals report (needs `DALALOS_API_KEY`) |

Key database tables: `market_ticks`, `candles`, `indicator_snapshots`, `levels_daily`, `signals`, `risk_decisions`, `orders`, `positions`, `rule_evaluations`, `news_scores`, `daily_state`, `event_log`, and `analytics.trade_facts`.

## 13. Troubleshooting

| Symptom                                                   | Likely cause and fix                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/health` shows `enabled: false`                          | `TRADING_ENABLED` is not `true` in `.env`. Fix and restart                                                                                                                                                                                                                                                                                                                                                                                                   |
| `running: false` after login                              | The day starts only when the feed first reports `connected`. Check `/market-data/status`; check logs for "Trading day failed to start"                                                                                                                                                                                                                                                                                                                       |
| Trading day fails with `column "short_id" does not exist` | Apply pending migrations with `npm run migrate` from `apps/backend`; migration 008 adds the persisted broker-tag mapping. The next feed connection retries day startup. A restart loses the in-memory paper order book                                                                                                                                                                                                                                       |
| "History load failed" for a symbol                        | The log and alert include Kite's error message and error type when supplied. Check the historical data subscription, session and connection; do not assume the symbol is invalid                                                                                                                                                                                                                                                                             |
| "Announcement fetch failed"                               | NSE polling failed, not trading startup or the LLM call. With the default RSS source the reason starts `NSE announcements RSS`; with `NSE_API`, `NSE session request` (homepage cookie) or `NSE announcements request` (API). Each times out after `newsConfig.fetchTimeoutMs` (15 seconds) and retries on the next 150-second poll. After 3 failures in a row a "News feed down" alert is raised. Missing news does not mean no adverse announcements exist |
| ASM/GSM `asOf 1970-01-01` or no ALL-scope event warning   | The surveillance list is old: run `npm run refdata:surveillance` and restart. The event warning is normal when none is near; maintain `data-ref/events.json` from verified calendars; do not invent dates or events just to silence warnings                                                                                                                                                                                                                 |
| Kite stream heartbeat timed out                           | No WebSocket message arrived for over 30 seconds. The stream reconnects automatically; check the connection and market-data status if it repeats. This is separate from database migration failures                                                                                                                                                                                                                                                          |
| Backend fails at start with "Invalid environment"         | A required variable is missing or invalid (for example `DATABASE_URL`). The message names the variable, never its value                                                                                                                                                                                                                                                                                                                                      |
| "Only TRADING_MODE=paper is supported"                    | You set another mode. Use `paper`                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Signals appear but are all rejected for the circuit check | Circuit limits did not load (Kite quote error or not logged in). Look for "Circuit limits could not be loaded"; log in again and restart                                                                                                                                                                                                                                                                                                                     |
| No signals at all                                         | Usual and normal: the rules are strict. Check that `NSE:NIFTY 50` is in the watchlist, history loaded, and `rule_evaluations` shows why candles were skipped                                                                                                                                                                                                                                                                                                 |
| `feed.live` is false                                      | A symbol is stale or Kite disconnected. Check the market-data status; the system repairs gaps from Kite history                                                                                                                                                                                                                                                                                                                                              |
| "Not flat after square-off" alert                         | A position did not close in the simulated broker. Check `positions` and the logs                                                                                                                                                                                                                                                                                                                                                                             |
| Dashboard empty                                           | No closed trades yet, or the ETL did not run. Pick the date and press _Rebuild day_                                                                                                                                                                                                                                                                                                                                                                          |
| EADDRINUSE: port 3000 in use                              | Another copy of the backend is running. Stop it first                                                                                                                                                                                                                                                                                                                                                                                                        |
| Kite login fails                                          | Check API key/secret and the redirect URL in the Kite developer console                                                                                                                                                                                                                                                                                                                                                                                      |
| Database connection errors                                | `docker ps`; restart with `docker compose -f infra/docker/compose.yaml up -d database`                                                                                                                                                                                                                                                                                                                                                                       |

## 14. Known limitations

- Paper only; no live broker yet.
- A backend restart in the middle of the day **loses open paper positions** (the kill switch and daily state survive).
- No manual kill-switch endpoint.
- ASM/GSM and events are empty placeholders until you fill them in; verify and maintain the seeded sectors.
- News: NSE only, no BSE feed; market cap and revenue are not yet passed into the prompt.
- Analytics: no signal-funnel view, trade-replay chart or backtest runs yet.
- Paper fills come from tick prices with fixed slippage. They ignore queue position and market impact, so real results will be somewhat worse.
- The code is tested thoroughly with simulated data, but it has not yet run through a full live market session.

## 15. Glossary

| Term                | Meaning                                                                                          |
| ------------------- | ------------------------------------------------------------------------------------------------ |
| **Paper trading**   | Trading with real prices and simulated orders                                                    |
| **IST**             | Indian Standard Time, the only clock the system uses for sessions                                |
| **5m / 15m candle** | Open, high, low, close and volume for a 5 or 15 minute period                                    |
| **VWAP**            | Volume-weighted average price for the day                                                        |
| **EMA / RSI / ATR** | Exponential moving average / relative strength index / average true range (typical candle size)  |
| **CPR, PDH, R1**    | Central pivot range, previous day high, first resistance: pre-computed support/resistance levels |
| **ORB**             | Opening range breakout: trading a break of the 09:15–09:30 range                                 |
| **Stop (SL)**       | The price where a losing trade is closed. SL-M is a stop-market order                            |
| **T1 / T2**         | First and second profit targets                                                                  |
| **R**               | The amount risked on a trade (entry to stop × quantity). +2R means you made twice the risk       |
| **Expectancy**      | Average R per trade after costs                                                                  |
| **MAE / MFE**       | Maximum adverse / favourable excursion: the worst and best price move during a trade             |
| **Slippage**        | Difference between the planned and actual fill price                                             |
| **Square-off**      | Closing all positions at market (15:15) so nothing is held overnight                             |
| **Kill switch**     | A one-way daily switch that blocks all new trading                                               |
| **ASM/GSM**         | Exchange surveillance lists of risky stocks the system will not trade                            |
| **ETL**             | The job that turns raw trading records into per-trade analytics                                  |

## Daily picks

`npm run picks` makes a list of 10 stocks for the next session, with target, stop, quantity and reason, and saves it.
See it at `/chart/picks.html`. With `PICKS_TRADING=on` the chosen
stocks are followed on Market Desk and traded on paper, apart from the normal trades. Details: [picks.md](picks.md).
