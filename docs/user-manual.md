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
  sector anywhere still passes F6, and the day start logs it.
- `groups.json` (optional) maps `NSE:SYMBOL` to a business group, for example
  `{"NSE:ADANIENT":"ADANI"}`. Stocks of one group move together on group news
  even across sectors, so the scanner picks at most `maxPerGroup` of them. The
  shipped file lists the Adani group's Nifty 100 stocks.
- `events.json` is an array such as
  `[{"name":"RBI policy","at":"2026-12-17T10:00:00+05:30","scope":"ALL"}]`.
  Enter RBI MPC and Union Budget dates from official calendars, and watchlist
  results dates from the NSE calendar. Use the `+05:30` offset. `ALL` (also the
  default when scope is omitted) pauses all symbols; `NSE:SYMBOL` pauses only
  that symbol. G7 applies in the 15 minutes up to and including the event.
- `asm-gsm.json` contains, for example,
  `{"asOf":"2026-12-17","symbols":["NSE:EXAMPLE"]}`. Refresh it from the
  official NSE ASM/GSM surveillance lists each morning; `asOf` is the IST date
  of the list. The shipped empty list and old date are placeholders, not a
  statement that no securities are restricted.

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
   npm run build && npm run start:prod      # or: npm run start:dev
   ```
   It listens on `http://127.0.0.1:3000`.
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

The system stops itself, writes the last events, and runs the analytics ETL for the day. Open the dashboard (section 7).

**5.4 Next morning**

Log in again at `/kite/login` (Kite sessions expire daily). A backend left
running starts the new day by itself once the feed connects.

**5.5 Stock selection (scanner)**

Each morning the scanner searches a **universe** and picks the day's stocks.
Settings are in `src/config/scanner.ts`:

| Setting        | Default                                           | Meaning                                                                                                                                              |
| -------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `universe`     | `NIFTY100`                                        | `NIFTY100` (from `data-ref/ind_nifty100list.csv`) or `FNO` (stocks with futures, from the Kite instrument list; trading is still cash intraday only) |
| `topN`         | 20                                                | Stocks picked per day                                                                                                                                |
| `maxPerSector` | 3                                                 | At most this many picks per sector                                                                                                                   |
| `maxPerGroup`  | 2                                                 | At most this many picks per business group (`data-ref/groups.json`)                                                                                  |
| `preOpenAt`    | 09:12                                             | When pre-open prices are read                                                                                                                        |
| `filters`      | price ≥ ₹100, average range ≥ 1%, gap ≤ 5%        | Hard filters                                                                                                                                         |
| `weights`      | rel. volume 0.35, gap 0.25, range 0.20, news 0.20 | Ranking score                                                                                                                                        |
| `enabled`      | true                                              | `false` trades `MARKET_DATA_WATCHLIST` every day                                                                                                     |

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

If the universe cannot be loaded, the scan fails, or the scanner is disabled,
the day trades `MARKET_DATA_WATCHLIST` instead and says so in the logs and
`system.alert`. Check the picks with:

```sql
SELECT symbol, stage, rank, round(score, 3) AS score, selected,
       excluded_reason, skipped_reason
FROM watchlist WHERE trade_date = current_date ORDER BY selected DESC, rank;
```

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

Then the **Risk Manager** runs its own checks (daily loss, max trades, max open positions, one position per symbol, loss streak, time window, stop on the correct side and within distance limits, reward:risk, price sanity versus the last price, spread, circuit proximity, ASM/GSM, adverse high-impact news, signal freshness, cooldown, feed health) and sizes the position so that the stop-out loss equals the risk per trade, capped by position value and margin. Every check is logged with the reason.

**Execution then manages the trade** (priority order): protective stop at the broker → 15:15 square-off → kill switch → T1 partial and breakeven → T2 → exit if a 5m candle closes beyond VWAP against the trade → time stop → adverse high-impact news.

Full detail and worked examples: [rules.md](rules.md).

## 9. Safety features

- **Paper only.** The app refuses to start in `live` mode. Live also needs `CONFIRM_LIVE=yes` and a broker that does not exist yet.
- **No order without an approved risk decision.** Only the execution module can place orders, and only through one gated, idempotent, rate-limited gateway (enforced by lint rules and tests).
- **Protective stop always.** If a stop cannot be placed after retries, the position is closed at market and a critical alert is raised.
- **Kill switch.** It trips on: daily loss limit, losing-streak limit, repeated broker rejections, and the feed being down for 60 seconds with open positions. When tripped, pending entries are cancelled, open positions are exited, and no new trades are approved for the day. It is saved to the database, so a restart does not reset it, and there is **no off switch** in code. There is no manual kill-switch button yet; to stop trading, stop the backend.
- **Fail closed.** Missing data (for example no circuit limits for a symbol) means rejection, not guessing.
- **News never trades.** It can only block or exit trades.
- **Announcement text is data.** It is delimited and never followed as instructions.
- **Secrets.** Keys come only from `.env`, are redacted from logs, and are never sent to the model.

## 10. News scoring (optional)

With `ANTHROPIC_API_KEY` set, the system polls NSE corporate announcements every ~2.5 minutes (08:30–15:30), skips routine filings and stocks outside your watchlist, and asks Claude to classify each announcement (category, sentiment, impact, confidence). Scores fade with a 90-minute half-life and feed the news filter and the exit-on-adverse-news rule.

- If Claude or NSE is unavailable, you get a neutral score and trading continues.
- Scores and raw model output are saved (`news_scores`) for audit.
- Without a key, news is neutral and a warning is logged at startup.
- **Check quality:** `npm run news:eval` scores a small built-in test set with the real model and prints accuracy. The shipped 24 cases are starters; replace them with about 50 real, hand-labelled announcements in `src/news/evalSet.ts` before trusting the numbers. Each run costs one API call per case.
- NSE sometimes blocks automated requests; expect warnings and neutral news in that case.

## 11. Replay: re-running a recorded day

Rebuilds candles for one instrument and day from the stored ticks, to verify the pipeline:

```bash
npm run replay -- --instrument NSE:TCS --date 2026-12-17 --twice
```

`--twice` runs it twice and requires identical output (determinism check). Other options: `--out file.json`, `--reference-url http://127.0.0.1:3000` (compare with Kite's candles for today), `--volume-tolerance 1`.

### Simulator: what would the system have traded?

The simulator replays a recorded day through the whole system (candles, indicators, signals, risk, paper fills, exits) in memory. It opens the database read-only and never contacts Kite.

```bash
npm run sim                                                   # API on 127.0.0.1:3100
npm run sim -- --date 2026-12-22 --symbol NSE:HAL             # one run, prints the report
npm run sim -- --date 2026-12-22 --symbol NSE:HAL --experiment orbTrendGate
```

The report shows the funnel (where trades stop), the rules that block most, and near misses: evaluations where a fully checked setup failed exactly one rule. A setup that stopped early (for example at `A_DAYTYPE` or `C3`) is counted as a blocker, never as a near miss, because its later rules were not checked.

`--set key=number` changes a numeric threshold for that run only. `--experiment name` switches on a named experiment:

| Experiment     | What it changes                                                                                                                      |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `orbTrendGate` | ORB may run on a CPR "range-likely" day when Nifty's regime is a trend in the trade's direction (`orb.dayTypeGate: 'CPR_OR_TREND'`). |

Experiments are off in `config/rules.ts`. A SIDEWAYS regime still allows only the pullback setup.

### Comparing an experiment over many days

```bash
npm run sim:compare -- --experiment orbTrendGate
npm run sim:compare -- --experiment orbTrendGate --from 2026-12-17 --to 2026-12-31 --out compare.json
```

Runs every recorded day (or `--date`, `--from`/`--to`, `--symbol`) once with the live rules and once per experiment, then prints signals, trades, win rate, gross and net P&L after charges, net R and the worst drawdown. All stocks with recorded ticks that day are simulated, so results can differ from the day's real picks. Days without Nifty ticks are skipped.

Turn an experiment on in `config/rules.ts` only if it beats the baseline on net R over many days, including range days. Then run it in paper mode for a few weeks before anything else.

## 12. Command and endpoint reference

Run npm commands in `apps/backend`.

| Command                                   | Purpose                                |
| ----------------------------------------- | -------------------------------------- |
| `npm run start:dev`                       | Run with auto-reload                   |
| `npm run build` then `npm run start:prod` | Production-style run                   |
| `npm run migrate`                         | Apply database migrations              |
| `npm run check`                           | Typecheck + lint + tests + e2e + build |
| `npm test`                                | Unit tests only                        |
| `npm run replay -- ...`                   | Replay a recorded day (section 11)     |
| `npm run sim -- ...`                      | Simulate a recorded day (section 11)   |
| `npm run sim:compare -- ...`              | Compare rules over days (section 11)   |
| `npm run scanner:scorecard -- ...`        | Check the scanner's picks (5.5)        |
| `npm run news:eval`                       | Measure news-scoring accuracy          |

| Endpoint                                                 | Purpose                                                |
| -------------------------------------------------------- | ------------------------------------------------------ | --------- | ------- | -------------- |
| `GET /kite/login`                                        | Start the daily Kite login                             |
| `GET /health`                                            | Trading and feed health                                |
| `GET /market-data/status`, `/candles`, `/ltp`, `/stream` | Market data                                            |
| `GET /api/analytics/summary                              | equity                                                 | breakdown | trades` | Analytics JSON |
| `POST /api/analytics/etl?date=&mode=`                    | Rebuild one day                                        |
| `GET /chart/index.html`, `/chart/dashboard.html`         | Chart and dashboard                                    |
| `GET /fundamental-analysis/:symbol`                      | Separate fundamentals report (needs `DALALOS_API_KEY`) |

Key database tables: `market_ticks`, `candles`, `indicator_snapshots`, `levels_daily`, `signals`, `risk_decisions`, `orders`, `positions`, `rule_evaluations`, `news_scores`, `daily_state`, `event_log`, and `analytics.trade_facts`.

## 13. Troubleshooting

| Symptom                                                   | Likely cause and fix                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/health` shows `enabled: false`                          | `TRADING_ENABLED` is not `true` in `.env`. Fix and restart                                                                                                                                                                                                                                                                                                                                                                                          |
| `running: false` after login                              | The day starts only when the feed first reports `connected`. Check `/market-data/status`; check logs for "Trading day failed to start"                                                                                                                                                                                                                                                                                                              |
| Trading day fails with `column "short_id" does not exist` | Apply pending migrations with `npm run migrate` from `apps/backend`; migration 008 adds the persisted broker-tag mapping. The next feed connection retries day startup. A restart loses the in-memory paper order book                                                                                                                                                                                                                              |
| "History load failed" for a symbol                        | The log and alert include Kite's error message and error type when supplied. Check the historical data subscription, session and connection; do not assume the symbol is invalid                                                                                                                                                                                                                                                                    |
| "Announcement fetch failed"                               | NSE polling failed, not trading startup or the LLM call. `NSE session request` identifies the homepage cookie request; `NSE announcements request` identifies the API request. Each times out after `newsConfig.fetchTimeoutMs` (15 seconds); polling retries on the next 150-second interval without blocking trading. Check NSE reachability from the backend host and any HTTP errors. Missing news does not mean no adverse announcements exist |
| ASM/GSM `asOf 1970-01-01` or no ALL-scope event warning   | Reference data still contains placeholders. Maintain `data-ref/asm-gsm.json` from official surveillance lists and `data-ref/events.json` from verified calendars; do not invent dates or events just to silence warnings                                                                                                                                                                                                                            |
| Kite stream heartbeat timed out                           | No WebSocket message arrived for over 30 seconds. The stream reconnects automatically; check the connection and market-data status if it repeats. This is separate from database migration failures                                                                                                                                                                                                                                                 |
| Backend fails at start with "Invalid environment"         | A required variable is missing or invalid (for example `DATABASE_URL`). The message names the variable, never its value                                                                                                                                                                                                                                                                                                                             |
| "Only TRADING_MODE=paper is supported"                    | You set another mode. Use `paper`                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Signals appear but are all rejected for the circuit check | Circuit limits did not load (Kite quote error or not logged in). Look for "Circuit limits could not be loaded"; log in again and restart                                                                                                                                                                                                                                                                                                            |
| No signals at all                                         | Usual and normal: the rules are strict. Check that `NSE:NIFTY 50` is in the watchlist, history loaded, and `rule_evaluations` shows why candles were skipped                                                                                                                                                                                                                                                                                        |
| `feed.live` is false                                      | A symbol is stale or Kite disconnected. Check the market-data status; the system repairs gaps from Kite history                                                                                                                                                                                                                                                                                                                                     |
| "Not flat after square-off" alert                         | A position did not close in the simulated broker. Check `positions` and the logs                                                                                                                                                                                                                                                                                                                                                                    |
| Dashboard empty                                           | No closed trades yet, or the ETL did not run. Pick the date and press _Rebuild day_                                                                                                                                                                                                                                                                                                                                                                 |
| EADDRINUSE: port 3000 in use                              | Another copy of the backend is running. Stop it first                                                                                                                                                                                                                                                                                                                                                                                               |
| Kite login fails                                          | Check API key/secret and the redirect URL in the Kite developer console                                                                                                                                                                                                                                                                                                                                                                             |
| Database connection errors                                | `docker ps`; restart with `docker compose -f infra/docker/compose.yaml up -d database`                                                                                                                                                                                                                                                                                                                                                              |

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
