# Trading Analytics and Dashboard

Analytics service, REST API and web dashboard for the Intraday AI Trading System. It reads what the trading system already stores (signals, risk decisions, orders, positions, news scores, candles), turns it into per-trade facts, computes performance metrics, and shows them in a dashboard.

The goal is to answer one question with data: **which setups, times, stocks and market conditions actually make money after costs, and which only lose it.**

> Companion to the main `README.md`. All table names below refer to the schema in that file.

---

## Table of contents

1. [Architecture](#1-architecture)
2. [Changes needed in the trading system](#2-changes-needed-in-the-trading-system)
3. [Data fetched from the trading system](#3-data-fetched-from-the-trading-system)
4. [ETL: building trade facts](#4-etl-building-trade-facts)
5. [Calculations](#5-calculations)
6. [Metrics](#6-metrics)
7. [Breakdowns (group-by dimensions)](#7-breakdowns-group-by-dimensions)
8. [Analytics schema](#8-analytics-schema)
9. [REST API](#9-rest-api)
10. [Frontend dashboard](#10-frontend-dashboard)
11. [Formatting rules](#11-formatting-rules)
12. [Project structure](#12-project-structure)
13. [Reading the results correctly](#13-reading-the-results-correctly)

---

## 1. Architecture

```
┌───────────────────────────┐
│ Trading system DB         │  signals, risk_decisions, orders,
│ (PostgreSQL)              │  positions, news_scores, candles,
└─────────────┬─────────────┘  daily_state, event_log
              │ read-only DB role
              ▼
┌───────────────────────────┐
│ Analytics ETL (TypeScript)│  15:40 IST daily + on demand
│ - enrich each trade       │  costs, R, MAE/MFE, regime, buckets
│ - write analytics.* tables│
└─────────────┬─────────────┘
              ▼
┌───────────────────────────┐
│ analytics schema          │  trade_facts, daily_facts,
│ (same Postgres)           │  signal_facts, metric views
└─────────────┬─────────────┘
              ▼
┌───────────────────────────┐
│ Analytics API (Fastify)   │  /api/analytics/*  JSON
└─────────────┬─────────────┘
              ▼
┌───────────────────────────┐
│ Dashboard (React + Vite)  │  KPIs, equity curve, drawdown,
│                           │  breakdowns, trade replay
└───────────────────────────┘
```

Principles:

- **Read-only.** The analytics service connects with a DB role that has `SELECT` only on the trading tables. It can never change trading data or place orders.
- **Separate schema.** Derived data lives in an `analytics` schema, so it can be dropped and rebuilt at any time.
- **Rebuildable.** The ETL is idempotent: running it again for a date replaces that date's rows.
- **Heavy maths in the ETL, light maths in the API.** The API mostly aggregates pre-computed facts.
- **Mode-aware.** Every row is tagged `backtest`, `paper` or `live`, and these are never mixed in one chart.

---

## 2. Changes needed in the trading system

A few fields must be recorded at trade time; they cannot be reconstructed reliably later.

```sql
ALTER TABLE signals   ADD COLUMN setup       TEXT NOT NULL DEFAULT 'BREAKOUT';  -- BREAKOUT | VWAP_PULLBACK | EMA_PULLBACK
ALTER TABLE signals   ADD COLUMN mode        TEXT NOT NULL DEFAULT 'paper';
ALTER TABLE signals   ADD COLUMN ltp_at_signal NUMERIC(12,2);
ALTER TABLE signals   ADD COLUMN strategy_version TEXT NOT NULL DEFAULT 'v1';   -- bump on every rule change
ALTER TABLE positions ADD COLUMN mode        TEXT NOT NULL DEFAULT 'paper';
ALTER TABLE positions ADD COLUMN initial_stop NUMERIC(12,2);                   -- stop at entry, before trailing
ALTER TABLE orders    ADD COLUMN mode        TEXT NOT NULL DEFAULT 'paper';

-- Every rule evaluation, including the ones that did NOT become signals
CREATE TABLE rule_evaluations (
  id          BIGSERIAL PRIMARY KEY,
  symbol      TEXT NOT NULL,
  ts          TIMESTAMPTZ NOT NULL,        -- 5m candle end
  side        TEXT,                        -- bias side, NULL if no bias
  rules       JSONB NOT NULL,              -- RuleResult[]
  news_score  NUMERIC(4,2),
  produced_signal BOOLEAN NOT NULL,
  mode        TEXT NOT NULL
);
```

Also keep Nifty 50 (index) candles in `candles` with `symbol = 'NIFTY 50'` for 5m, 15m and 1d. The index is subscribed in the ticker alongside the watchlist.

---

## 3. Data fetched from the trading system

| Source table | Fields used | Used for |
|---|---|---|
| `positions` | id, signal_id, symbol, side, quantity, entry_price, initial_stop, target, exit_price, exit_reason, pnl, opened_at, closed_at, mode | One row per trade: core of everything |
| `signals` | id, setup, entry, stop_loss, target, rules, news_score, ltp_at_signal, created_at | Setup, planned levels, rule details |
| `orders` | signal_id, kind, order_type, quantity, price, avg_price, status, created_at, updated_at | Slippage, fill time, turnover for costs |
| `risk_decisions` | signal_id, approved, quantity, checks | Rejection reasons |
| `rule_evaluations` | symbol, ts, side, rules, produced_signal | Funnel, rule failure analysis |
| `news_scores` | symbol, sentiment, impact, confidence, category, published_at | News effect on trades |
| `candles` | symbol, timeframe, start_ts, OHLCV | MAE/MFE, market regime, trade replay chart |
| `daily_state` | trade_date, starting_capital, kill_switch, kill_reason | Equity curve base, kill-switch days |
| `watchlist` | trade_date, symbol, sources, score | Which source found the winners |

Fetching is done with SQL from the ETL (not through the trading app's code), using a read-only connection string `ANALYTICS_SOURCE_DB_URL`.

---

## 4. ETL: building trade facts

### 4.1 Schedule

| When | Job |
|---|---|
| 15:40 IST, trading days | `etl:day` for today |
| On demand | `etl:day --date 2026-12-17` or `etl:range --from --to` (rebuild) |
| After each backtest run | `etl:run --run-id <id>` |
| Every 5 min during market (optional) | `etl:live` for an intraday view (closed trades only) |

### 4.2 Steps for one day

```
1. Load closed positions for the date (+ their signal, orders, risk decision)
2. For each trade:
     a. compute costs                        (§5.1)
     b. gross and net P&L                    (§5.2)
     c. R multiple                           (§5.3)
     d. slippage                             (§5.4)
     e. MAE / MFE from 5m candles            (§5.5)
     f. holding time, entry time bucket      (§5.6)
     g. market regime at entry (Nifty)       (§5.7)
     h. news bucket at entry                 (§5.8)
     i. watchlist source
3. Upsert analytics.trade_facts (delete + insert for that date, in one transaction)
4. Aggregate analytics.daily_facts (P&L, equity, drawdown)
5. Aggregate analytics.signal_facts (funnel counts, rule failures, rejections)
6. Refresh materialized views
```

### 4.3 Trade fact type

```ts
// src/analytics/types.ts
export type Mode = "backtest" | "paper" | "live";
export type Regime = "TREND_UP" | "TREND_DOWN" | "SIDEWAYS";
export type NewsBucket = "STRONG_NEG" | "NEG" | "NEUTRAL" | "POS" | "STRONG_POS" | "NONE";
export type TimeBucket = "09:30-10:00" | "10:00-11:00" | "11:00-12:00" | "12:00-13:00" | "13:00-14:00" | "14:00-14:45";

export interface TradeFact {
  positionId: string;
  signalId: string;
  mode: Mode;
  tradeDate: string;            // YYYY-MM-DD (IST)
  symbol: string;
  side: "BUY" | "SELL";
  setup: string;

  quantity: number;
  plannedEntry: number;
  actualEntry: number;
  initialStop: number;
  target: number;
  exitPrice: number;
  exitReason: "STOP" | "TARGET" | "SQUARE_OFF" | "KILL_SWITCH" | "NEWS" | "MANUAL";

  turnover: number;             // buy value + sell value
  costs: CostBreakdown;
  grossPnl: number;
  netPnl: number;

  riskPerShare: number;         // |actualEntry - initialStop|
  riskAmount: number;           // riskPerShare * quantity
  rMultiple: number;            // netPnl / riskAmount
  grossR: number;

  entrySlippage: number;        // in ₹ per share, positive = worse
  exitSlippage: number;
  slippageCost: number;         // total ₹

  maeR: number;                 // max adverse excursion in R (<= 0)
  mfeR: number;                 // max favourable excursion in R (>= 0)

  openedAt: string;             // ISO, IST offset
  closedAt: string;
  holdingMinutes: number;
  timeBucket: TimeBucket;
  weekday: number;              // 1 = Mon

  regime: Regime;
  niftyChangeAtEntryPct: number;
  newsScore: number | null;
  newsBucket: NewsBucket;
  watchlistSources: string[];
  rulesSnapshot: { id: string; detail: string }[];
}
```

---

## 5. Calculations

### 5.1 Transaction costs

Intraday equity costs have several parts. **Rates change**, so they live in config with an `effectiveFrom` date and must be checked against your broker's current charges page / brokerage calculator. Never hard-code them in logic.

```ts
// src/analytics/config/costs.ts
export interface CostRates {
  effectiveFrom: string;
  brokeragePct: number;        // per executed order, as fraction of order value
  brokerageCap: number;        // ₹ cap per executed order
  sttSellPct: number;          // intraday equity: on sell side
  exchangeTxnPct: number;      // on turnover
  sebiFeePerCrore: number;     // ₹ per crore of turnover
  stampDutyBuyPct: number;     // on buy side
  gstPct: number;              // on brokerage + exchange txn + SEBI fee
}

export const COST_RATES: CostRates[] = [
  { effectiveFrom: "2026-01-01", /* fill from broker's current charges page */ } as CostRates,
];
```

```ts
export interface CostBreakdown {
  brokerage: number; stt: number; exchangeTxn: number;
  sebiFee: number; stampDuty: number; gst: number; total: number;
}

export function computeCosts(buyValue: number, sellValue: number, r: CostRates): CostBreakdown {
  const turnover = buyValue + sellValue;
  const brk = (v: number) => Math.min(v * r.brokeragePct, r.brokerageCap);
  const brokerage   = brk(buyValue) + brk(sellValue);
  const stt         = sellValue * r.sttSellPct;
  const exchangeTxn = turnover * r.exchangeTxnPct;
  const sebiFee     = (turnover / 1e7) * r.sebiFeePerCrore;
  const stampDuty   = buyValue * r.stampDutyBuyPct;
  const gst         = (brokerage + exchangeTxn + sebiFee) * r.gstPct;
  const total = brokerage + stt + exchangeTxn + sebiFee + stampDuty + gst;
  return { brokerage, stt, exchangeTxn, sebiFee, stampDuty, gst, total };
}
```

For a short trade the sell happens first; `buyValue` and `sellValue` are still the buy-side and sell-side values.

Each component is rounded the way the broker's contract note does (usually to 2 decimals, per order or per day). Reconcile monthly against actual contract notes in `live` mode.

### 5.2 P&L

```ts
const dir = side === "BUY" ? 1 : -1;
grossPnl = dir * (exitPrice - actualEntry) * quantity;
netPnl   = grossPnl - costs.total;
```

### 5.3 R multiple

R = the money you planned to risk on the trade.

```ts
riskPerShare = Math.abs(actualEntry - initialStop);
riskAmount   = riskPerShare * quantity;
rMultiple    = netPnl / riskAmount;     // e.g. +2.0 = won twice the risk, -1.1 = lost a bit more than planned
grossR       = grossPnl / riskAmount;
```

Use `initialStop`, not a trailed stop, so every trade is measured against what was risked at entry.

### 5.4 Slippage

```ts
// positive = worse than planned
entrySlippage = dir * (actualEntry - plannedEntry);
exitSlippage  = exitReason === "STOP"   ? dir * (initialStop - exitPrice)
              : exitReason === "TARGET" ? dir * (target - exitPrice)
              : 0;                                  // market exits: no planned price
slippageCost  = (entrySlippage + exitSlippage) * quantity;
```

### 5.5 MAE / MFE

From 5m candles between `openedAt` and `closedAt`:

```ts
const lows  = candles.map(c => c.low);
const highs = candles.map(c => c.high);
const worst = side === "BUY" ? Math.min(...lows)  : Math.max(...highs);
const best  = side === "BUY" ? Math.max(...highs) : Math.min(...lows);
maeR = dir * (worst - actualEntry) / riskPerShare;   // <= 0
mfeR = dir * (best  - actualEntry) / riskPerShare;   // >= 0
```

Why it matters:

- Many winners with `maeR` near −0.9 → stop is barely surviving; entries may be early.
- Many losers with `mfeR` ≥ 1.0 → trades were in profit and then reversed; consider a trailing stop or partial exit at 1R.
- Average `mfeR` of winners well above 2 → target may be too close.

### 5.6 Time fields

- `holdingMinutes = (closedAt - openedAt) / 60000`
- `timeBucket` from entry time in IST (see `TimeBucket`).
- `weekday` from trade date.

### 5.7 Market regime (Nifty 50)

Computed from Nifty candles at the moment of entry, using only data available then (no look-ahead):

```ts
function regimeAt(entry: Date, nifty15m: IndicatorSnapshot, niftyOpen: number, niftyLast: number): Regime {
  const dayChangePct = (niftyLast - niftyOpen) / niftyOpen * 100;
  const emaGapPct = (nifty15m.ema9 - nifty15m.ema20) / nifty15m.ema20 * 100;
  if (emaGapPct >  0.10 && dayChangePct >  0.25) return "TREND_UP";
  if (emaGapPct < -0.10 && dayChangePct < -0.25) return "TREND_DOWN";
  return "SIDEWAYS";
}
```

Thresholds live in config. Also record whether the trade was **with** the market (`BUY` in `TREND_UP`, `SELL` in `TREND_DOWN`), **against** it, or in `SIDEWAYS`.

### 5.8 News bucket

From `signals.news_score` (effective score at signal time):

| Score | Bucket |
|---|---|
| null / no news | `NONE` |
| ≤ −0.5 | `STRONG_NEG` |
| −0.5 to −0.15 | `NEG` |
| −0.15 to 0.15 | `NEUTRAL` |
| 0.15 to 0.5 | `POS` |
| ≥ 0.5 | `STRONG_POS` |

For analysis, flip the sign for short trades so "news in the trade's favour" is always positive.

---

## 6. Metrics

All metrics are computed for any filter (date range, mode, symbol, setup, etc.).

| Metric | Formula | What it tells you |
|---|---|---|
| Trades (n) | count | Sample size. Below ~30, treat other numbers as noise |
| Win rate | wins / n (win = netPnl > 0) | How often you win |
| Avg win R | mean(rMultiple \| win) | Size of a typical win |
| Avg loss R | mean(rMultiple \| loss) | Size of a typical loss (should be near −1) |
| **Expectancy (R)** | mean(rMultiple) | **Main number.** Average R earned per trade after costs. Must be > 0 |
| Expectancy (₹) | mean(netPnl) | Same, in rupees |
| Profit factor | Σ wins ₹ / |Σ losses ₹| | > 1.3 is healthy; < 1 loses money |
| Net P&L | Σ netPnl | Total result |
| Gross P&L | Σ grossPnl | Before costs |
| Cost drag | Σ costs / Σ |grossPnl| | Share of the edge eaten by costs |
| Total slippage | Σ slippageCost | Execution quality |
| Max drawdown | max over time of (peak equity − equity) | Worst fall from a high, ₹ and % |
| Max drawdown (R) | same on cumulative R | Risk-normalised drawdown |
| Longest losing streak | max consecutive losses | Prepare for it mentally and in risk limits |
| Avg holding time | mean(holdingMinutes) | Winners vs losers compared |
| Daily Sharpe (approx.) | mean(daily net) / stdev(daily net) × √252 | Return per unit of daily volatility |
| % days profitable | profitable days / trading days | Consistency |
| Exit reason mix | % STOP / TARGET / SQUARE_OFF / ... | Many SQUARE_OFF → targets too far or entries too late |

```ts
// src/analytics/metrics.ts
export function summarize(trades: TradeFact[]): Summary {
  const n = trades.length;
  const wins = trades.filter(t => t.netPnl > 0);
  const losses = trades.filter(t => t.netPnl <= 0);
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const mean = (xs: number[]) => (xs.length ? sum(xs) / xs.length : 0);

  const grossWin = sum(wins.map(t => t.netPnl));
  const grossLoss = Math.abs(sum(losses.map(t => t.netPnl)));

  return {
    n,
    winRate: n ? wins.length / n : 0,
    avgWinR: mean(wins.map(t => t.rMultiple)),
    avgLossR: mean(losses.map(t => t.rMultiple)),
    expectancyR: mean(trades.map(t => t.rMultiple)),
    expectancyInr: mean(trades.map(t => t.netPnl)),
    profitFactor: grossLoss ? grossWin / grossLoss : null,
    netPnl: sum(trades.map(t => t.netPnl)),
    grossPnl: sum(trades.map(t => t.grossPnl)),
    totalCosts: sum(trades.map(t => t.costs.total)),
    totalSlippage: sum(trades.map(t => t.slippageCost)),
    longestLosingStreak: longestStreak(trades, t => t.netPnl <= 0),
    lowSample: n < 30,
  };
}
```

### Equity and drawdown (daily)

```ts
let equity = startingCapital, peak = startingCapital;
for (const d of days) {                 // sorted by date
  equity += d.netPnl;
  peak = Math.max(peak, equity);
  d.equity = equity;
  d.drawdown = equity - peak;           // <= 0
  d.drawdownPct = (equity - peak) / peak * 100;
}
```

For backtests, use a fixed starting capital. For live, use `daily_state.starting_capital` of the first day and add deposits/withdrawals as separate cash-flow rows, so they do not appear as profit or loss.

---

## 7. Breakdowns (group-by dimensions)

Every breakdown returns, per group: `n`, win rate, expectancy R, net P&L, profit factor, and a `lowSample` flag.

| Dimension | Values | Question it answers |
|---|---|---|
| `setup` | BREAKOUT, VWAP_PULLBACK, ... | Which entry pattern works |
| `timeBucket` | 09:30–10:00 ... 14:00–14:45 | Which time of day works |
| `symbol` | each stock | Which stocks suit the system |
| `side` | BUY, SELL | Longs vs shorts |
| `regime` | TREND_UP, TREND_DOWN, SIDEWAYS | Does the market filter matter |
| `withMarket` | WITH, AGAINST, SIDEWAYS | Trading against Nifty |
| `newsBucket` | STRONG_NEG ... STRONG_POS, NONE | Does the news agent add value |
| `exitReason` | STOP, TARGET, ... | How trades end |
| `weekday` | Mon–Fri | Day-of-week effect |
| `watchlistSource` | most_active, pre_open, news | Which scanner source finds good stocks |
| `volumeRatioBucket` | 1.5–2, 2–3, 3+ | Is a stronger volume filter better |
| `rsiBucket` | <40, 40–55, 55–70 | RSI level at entry |

Two-way breakdowns (heatmap): `setup × timeBucket`, `setup × regime`, `symbol × side`.

### Signal funnel and rule analysis

From `rule_evaluations`, `signals`, `risk_decisions`, `positions`:

```
candles evaluated  →  had bias  →  all rules passed  →  passed news gate
   →  risk approved  →  entry filled  →  closed in profit
```

- **Rule failure rate:** for each rule id, % of evaluations where it was the *only* failing rule ("near misses"). If a rule blocks many near misses and backtests show those would have been profitable, it may be too strict.
- **Risk rejection reasons:** count of each failed `RiskCheckResult.id`.
- **News gate check:** compare trades taken vs signals blocked by news. Simulate the blocked ones from candles (same entry/stop/target logic) to see if the gate saved money.

---

## 8. Analytics schema

```sql
CREATE SCHEMA IF NOT EXISTS analytics;

CREATE TABLE analytics.trade_facts (
  position_id      UUID PRIMARY KEY,
  signal_id        UUID NOT NULL,
  mode             TEXT NOT NULL,
  trade_date       DATE NOT NULL,
  symbol           TEXT NOT NULL,
  side             TEXT NOT NULL,
  setup            TEXT NOT NULL,
  quantity         INT NOT NULL,
  planned_entry    NUMERIC(12,2) NOT NULL,
  actual_entry     NUMERIC(12,2) NOT NULL,
  initial_stop     NUMERIC(12,2) NOT NULL,
  target           NUMERIC(12,2) NOT NULL,
  exit_price       NUMERIC(12,2) NOT NULL,
  exit_reason      TEXT NOT NULL,
  turnover         NUMERIC(14,2) NOT NULL,
  costs            JSONB NOT NULL,             -- CostBreakdown
  cost_total       NUMERIC(10,2) NOT NULL,
  gross_pnl        NUMERIC(12,2) NOT NULL,
  net_pnl          NUMERIC(12,2) NOT NULL,
  risk_amount      NUMERIC(12,2) NOT NULL,
  r_multiple       NUMERIC(6,3) NOT NULL,
  gross_r          NUMERIC(6,3) NOT NULL,
  slippage_cost    NUMERIC(10,2) NOT NULL,
  mae_r            NUMERIC(6,3),
  mfe_r            NUMERIC(6,3),
  opened_at        TIMESTAMPTZ NOT NULL,
  closed_at        TIMESTAMPTZ NOT NULL,
  holding_minutes  INT NOT NULL,
  time_bucket      TEXT NOT NULL,
  weekday          SMALLINT NOT NULL,
  regime           TEXT NOT NULL,
  with_market      TEXT NOT NULL,
  nifty_change_pct NUMERIC(6,3),
  news_score       NUMERIC(4,2),
  news_bucket      TEXT NOT NULL,
  volume_ratio     NUMERIC(6,2),
  rsi_at_entry     NUMERIC(5,2),
  watchlist_sources TEXT[] NOT NULL,
  rules_snapshot   JSONB NOT NULL,
  etl_run_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ON analytics.trade_facts (mode, trade_date);
CREATE INDEX ON analytics.trade_facts (mode, setup);
CREATE INDEX ON analytics.trade_facts (mode, symbol);

CREATE TABLE analytics.daily_facts (
  mode           TEXT NOT NULL,
  trade_date     DATE NOT NULL,
  trades         INT NOT NULL,
  wins           INT NOT NULL,
  gross_pnl      NUMERIC(12,2) NOT NULL,
  costs          NUMERIC(12,2) NOT NULL,
  net_pnl        NUMERIC(12,2) NOT NULL,
  net_r          NUMERIC(8,3) NOT NULL,
  equity         NUMERIC(14,2) NOT NULL,
  peak_equity    NUMERIC(14,2) NOT NULL,
  drawdown       NUMERIC(14,2) NOT NULL,
  drawdown_pct   NUMERIC(6,3) NOT NULL,
  regime_day     TEXT,                       -- Nifty day type at close
  kill_switch    BOOLEAN NOT NULL,
  PRIMARY KEY (mode, trade_date)
);

CREATE TABLE analytics.signal_facts (
  mode              TEXT NOT NULL,
  trade_date        DATE NOT NULL,
  evaluations       INT NOT NULL,
  with_bias         INT NOT NULL,
  rules_passed      INT NOT NULL,
  news_blocked      INT NOT NULL,
  risk_approved     INT NOT NULL,
  risk_rejected     INT NOT NULL,
  filled            INT NOT NULL,
  rule_fail_counts  JSONB NOT NULL,          -- { "VOLUME_CONFIRM": 120, ... }
  only_fail_counts  JSONB NOT NULL,          -- near misses per rule
  risk_reject_counts JSONB NOT NULL,         -- { "MAX_OPEN_POSITIONS": 4, ... }
  PRIMARY KEY (mode, trade_date)
);
```

---

## 9. REST API

Fastify + TypeScript, JSON responses, all times in IST ISO strings. Validation with `zod`.

### 9.1 Common query parameters

| Param | Type | Default | Notes |
|---|---|---|---|
| `mode` | `backtest \| paper \| live` | `paper` | Required in practice; never mix modes |
| `from`, `to` | `YYYY-MM-DD` | last 30 days | Inclusive |
| `symbol` | string, comma list | all | |
| `setup` | string, comma list | all | |
| `side` | `BUY \| SELL` | all | |
| `regime` | comma list | all | |
| `runId` | string | — | Backtest run filter |

```ts
// src/analytics/api/filters.ts
export const FilterSchema = z.object({
  mode: z.enum(["backtest", "paper", "live"]).default("paper"),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  symbol: z.string().optional(),
  setup: z.string().optional(),
  side: z.enum(["BUY", "SELL"]).optional(),
  regime: z.string().optional(),
  runId: z.string().optional(),
});
```

### 9.2 Endpoints

| Method & path | Returns | Chart / view |
|---|---|---|
| `GET /api/analytics/summary` | `Summary` (§6) | KPI tiles |
| `GET /api/analytics/equity` | `{ date, equity, netPnl, cumR }[]` | Equity curve |
| `GET /api/analytics/drawdown` | `{ date, drawdown, drawdownPct }[]` | Drawdown area chart |
| `GET /api/analytics/calendar` | `{ date, netPnl, trades }[]` | Daily P&L calendar heatmap |
| `GET /api/analytics/breakdown?by=setup` | `BreakdownRow[]` | Bar chart by dimension |
| `GET /api/analytics/heatmap?x=setup&y=timeBucket` | `HeatmapCell[]` | Two-way heatmap |
| `GET /api/analytics/r-distribution` | `{ bucket, count }[]` (0.25R bins) | R histogram |
| `GET /api/analytics/mae-mfe` | `{ positionId, maeR, mfeR, rMultiple, win }[]` | MAE/MFE scatter |
| `GET /api/analytics/costs` | per-component totals + gross vs net by month | Cost breakdown |
| `GET /api/analytics/slippage` | `{ bucket, count }[]` + by symbol | Slippage histogram |
| `GET /api/analytics/funnel` | counts per funnel stage | Funnel chart |
| `GET /api/analytics/rules` | per rule: fail count, only-fail count | Rule bar chart |
| `GET /api/analytics/risk-rejections` | per check id: count | Rejection bar chart |
| `GET /api/analytics/news-impact` | breakdown by newsBucket + scatter points | News effect |
| `GET /api/analytics/trades?page=&pageSize=&sort=` | paged `TradeFact[]` | Trades table |
| `GET /api/analytics/trades/:positionId` | `TradeDetail` | Trade replay |
| `POST /api/analytics/etl/run` | `{ jobId }` | Admin: rebuild a date range |

### 9.3 Response types

```ts
export interface BreakdownRow {
  key: string;               // e.g. "VWAP_PULLBACK"
  n: number;
  winRate: number;           // 0..1
  expectancyR: number;
  netPnl: number;
  profitFactor: number | null;
  avgHoldingMinutes: number;
  lowSample: boolean;        // n < 30
}

export interface HeatmapCell {
  x: string; y: string;
  n: number; expectancyR: number; netPnl: number; lowSample: boolean;
}

export interface TradeDetail {
  trade: TradeFact;
  candles: { t: string; o: number; h: number; l: number; c: number; v: number }[];  // 5m, 09:15–15:30
  markers: { t: string; type: "SIGNAL" | "ENTRY" | "EXIT"; price: number }[];
  levels: { entry: number; stop: number; target: number; vwap: { t: string; v: number }[] };
  rules: { id: string; passed: boolean; detail: string }[];
  risk: { id: string; passed: boolean; detail: string }[];
  news: { publishedAt: string; summary: string; sentiment: number; impact: string }[];
  niftyCandles: { t: string; c: number }[];
}

export interface ApiError { error: string; details?: unknown }
```

### 9.4 Example query (breakdown)

```sql
SELECT setup AS key,
       count(*)                                         AS n,
       avg((net_pnl > 0)::int)                          AS win_rate,
       avg(r_multiple)                                  AS expectancy_r,
       sum(net_pnl)                                     AS net_pnl,
       sum(net_pnl) FILTER (WHERE net_pnl > 0)
         / NULLIF(abs(sum(net_pnl) FILTER (WHERE net_pnl <= 0)), 0) AS profit_factor,
       avg(holding_minutes)                             AS avg_holding_minutes
FROM analytics.trade_facts
WHERE mode = $1 AND trade_date BETWEEN $2 AND $3
GROUP BY setup
ORDER BY expectancy_r DESC;
```

`by` is validated against a whitelist of column names (never interpolated from user input directly).

### 9.5 Caching and security

- Cache responses in memory keyed by `path + query`, cleared when the ETL finishes.
- The dashboard is for personal use: bind to `localhost` or put it behind authentication (e.g. a reverse proxy with basic auth or an SSO proxy). Never expose it publicly without auth.
- The API has no endpoint that writes to trading tables.

---

## 10. Frontend dashboard

### 10.1 Stack

| Concern | Choice |
|---|---|
| Framework | React + Vite + TypeScript |
| Data fetching | TanStack Query (caching, loading/error states) |
| Charts | Apache ECharts (`echarts-for-react`) or Recharts for standard charts |
| Price chart (trade replay) | TradingView `lightweight-charts` |
| Tables | TanStack Table |
| Styling | Tailwind CSS |
| State for filters | URL query string (shareable, back-button friendly) |

### 10.2 Global filter bar (all pages)

Mode (paper / live / backtest, **required**), date range, symbol, setup, side. Changing a filter updates the URL and refetches.

### 10.3 Pages and charts

**1. Overview**

| Element | Data | Chart |
|---|---|---|
| KPI tiles | `/summary` | Net P&L, expectancy R, win rate, profit factor, max drawdown, trades (n), cost drag |
| Equity curve | `/equity` | Line chart (₹), with toggle to cumulative R |
| Drawdown | `/drawdown` | Area chart below the equity curve, shared x-axis |
| Daily P&L calendar | `/calendar` | Calendar heatmap, green/red intensity by ₹ |
| Exit reason mix | `/breakdown?by=exitReason` | Horizontal stacked bar |

**2. What works (breakdowns)**

| Element | Data | Chart |
|---|---|---|
| Expectancy by setup | `/breakdown?by=setup` | Bar chart of expectancy R, label `n` on each bar |
| Expectancy by time of day | `/breakdown?by=timeBucket` | Bar chart |
| Expectancy by market regime | `/breakdown?by=regime` and `withMarket` | Bar chart |
| Setup × time heatmap | `/heatmap?x=setup&y=timeBucket` | Heatmap; cells with `lowSample` greyed and hatched |
| By symbol | `/breakdown?by=symbol` | Sorted bar chart (best to worst) |
| By weekday, side, source | `/breakdown?by=...` | Small bar charts |

**3. Trade quality**

| Element | Data | Chart |
|---|---|---|
| R distribution | `/r-distribution` | Histogram, vertical line at 0 and at expectancy |
| MAE vs final R | `/mae-mfe` | Scatter: x = maeR, y = rMultiple, colour = win/loss |
| MFE vs final R | `/mae-mfe` | Scatter: x = mfeR, y = rMultiple |
| Holding time | `/trades` aggregated | Box plot or histogram, winners vs losers |

**4. Signals and risk**

| Element | Data | Chart |
|---|---|---|
| Signal funnel | `/funnel` | Funnel / horizontal bar with drop-off % |
| Rule blocks | `/rules` | Bar: total fails and "only failing rule" per rule |
| Risk rejections | `/risk-rejections` | Bar by check id |
| Kill-switch days | `/calendar` filtered | Marked on the calendar |

**5. News**

| Element | Data | Chart |
|---|---|---|
| Expectancy by news bucket | `/news-impact` | Bar chart |
| News score vs R | `/news-impact` | Scatter with trend line |
| Blocked-by-news simulation | `/news-impact` | Two numbers: simulated R of blocked signals vs taken trades |

**6. Costs and execution**

| Element | Data | Chart |
|---|---|---|
| Gross vs net P&L by month | `/costs` | Grouped bars |
| Cost components | `/costs` | Stacked bar (brokerage, STT, exchange, GST, stamp, SEBI) |
| Slippage distribution | `/slippage` | Histogram, plus table by symbol |

**7. Trades**

- Table: date, time, symbol, side, setup, qty, entry, exit, exit reason, net P&L, R, MAE R, MFE R, regime, news bucket. Sortable, filterable, CSV export.
- Click a row → **Trade replay** drawer:
  - 5m candlestick chart (`lightweight-charts`) with VWAP line, EMA9/EMA20, horizontal lines for entry, stop and target, and markers for signal, entry and exit.
  - Nifty mini-chart for the same day.
  - Rule results and risk checks with pass/fail badges.
  - News items scored around the trade.

### 10.4 Data flow in the frontend

```ts
// src/web/api/client.ts
export const api = {
  summary:  (f: Filters) => get<Summary>("/api/analytics/summary", f),
  equity:   (f: Filters) => get<EquityPoint[]>("/api/analytics/equity", f),
  breakdown:(f: Filters, by: Dimension) => get<BreakdownRow[]>("/api/analytics/breakdown", { ...f, by }),
  trade:    (id: string) => get<TradeDetail>(`/api/analytics/trades/${id}`),
};

// src/web/hooks/useBreakdown.ts
export const useBreakdown = (by: Dimension) => {
  const filters = useFilters();                 // from URL
  return useQuery({ queryKey: ["breakdown", by, filters],
                    queryFn: () => api.breakdown(filters, by),
                    staleTime: 5 * 60_000 });
};
```

Every chart component handles three states: loading (skeleton), error (message + retry), empty ("No trades for this filter").

---

## 11. Formatting rules

| Value | Format | Example |
|---|---|---|
| Rupees | `Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" })`, lakh/crore grouping | ₹1,25,430.50 |
| Large rupees on axes | compact | ₹1.25L, ₹2.1Cr |
| P&L sign | explicit `+` / `−`, green / red, plus an arrow or sign so colour is not the only cue | +₹2,340 / −₹1,120 |
| R multiple | 2 decimals with `R` | +1.85R |
| Percent | 1 decimal | 42.5% |
| Win rate with sample | `42.5% (n=87)` | always show n |
| Time | IST, 24-hour | 10:35 |
| Dates | `17 Dec 2026` in UI, ISO in API | |
| Low sample | value shown in grey with a tooltip "fewer than 30 trades" | |

```ts
export const inr = (v: number) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format(v);
export const rFmt = (v: number) => `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(2)}R`;
```

---

## 12. Project structure

```
src/
  analytics/
    config/
      costs.ts            # dated cost rates (fill from broker)
      regime.ts           # regime thresholds
      buckets.ts          # time, news, volume, RSI buckets
    etl/
      runDay.ts
      runRange.ts
      loadSource.ts       # SQL against trading tables (read-only role)
      enrichTrade.ts      # costs, R, slippage, MAE/MFE, regime, buckets
      buildDaily.ts
      buildSignalFacts.ts
      simulateBlocked.ts  # replay news-blocked signals on candles
    metrics/
      summary.ts
      equity.ts
      breakdown.ts
      distribution.ts
    db/
      schema.sql
      queries/            # one file per endpoint query
    api/
      server.ts           # Fastify
      filters.ts
      routes/
        summary.ts  equity.ts  breakdown.ts  heatmap.ts  trades.ts
        funnel.ts  rules.ts  news.ts  costs.ts  etl.ts
    types.ts
web/
  src/
    api/client.ts
    hooks/
    components/
      charts/  EquityChart.tsx  DrawdownChart.tsx  BreakdownBar.tsx
               Heatmap.tsx  RHistogram.tsx  MaeMfeScatter.tsx  Funnel.tsx
               CalendarHeatmap.tsx  TradeReplay.tsx
      KpiTile.tsx  FilterBar.tsx  TradesTable.tsx
    pages/
      Overview.tsx  WhatWorks.tsx  TradeQuality.tsx  SignalsRisk.tsx
      News.tsx  Costs.tsx  Trades.tsx
    format.ts
tests/
  analytics/  costs.test.ts  rMultiple.test.ts  maeMfe.test.ts  equity.test.ts  regime.test.ts
```

---

## 13. Reading the results correctly

- **Expectancy after costs is the main number**, not win rate. A 40% win rate with +2R winners can be profitable; a 70% win rate can still lose money.
- **Sample size.** Ignore any group with fewer than ~30 trades. Show `n` everywhere.
- **Do not overfit.** If you change rules because of what the dashboard shows, test the change on a different period (out-of-sample) or on new paper trades before trusting it. Tuning many filters on the same history will always look good on that history.
- **Keep modes separate.** Backtest, paper and live behave differently (fills, slippage, latency). Compare them side by side; never add them together.
- **Reconcile live numbers** with broker contract notes and P&L statements every month.
- **Change one thing at a time**, and tag each rule change with a version (`strategy_version` on signals) so before/after can be compared.

> This dashboard measures the system's past results. It does not predict future returns, and it is not financial advice.
