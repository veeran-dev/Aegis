# Intraday AI Trading System

An automated intraday trading system for NSE stocks, written in TypeScript. It scans for liquid stocks, filters them on fundamentals, reads exchange announcements with an LLM-based news agent, generates signals from technical indicators on multiple timeframes, and places orders through the Zerodha Kite Connect API. A hard-coded risk manager checks every order before it goes out.

> **Disclaimer:** This is a personal engineering project, not financial advice. Automated trading can lose money quickly. Run it in paper-trading mode for several weeks before going live, and confirm the current SEBI and broker requirements for retail algorithmic trading through APIs before placing real orders.

---

## Table of contents

1. [Design principles](#1-design-principles)
2. [Architecture](#2-architecture)
3. [Daily schedule](#3-daily-schedule-ist)
4. [Core types and event bus](#4-core-types-and-event-bus)
5. [Database schema](#5-database-schema)
6. [Scanner and watchlist](#6-scanner-and-watchlist)
7. [Market data: ticks to candles](#7-market-data-ticks-to-candles)
8. [Indicators](#8-indicators)
9. [News agent](#9-news-agent)
10. [Signal engine](#10-signal-engine)
11. [Risk manager](#11-risk-manager)
12. [Order execution and position monitor](#12-order-execution-and-position-monitor)
13. [Configuration](#13-configuration)
14. [Tech stack and MCP](#14-tech-stack-and-mcp)
15. [Project structure](#15-project-structure)
16. [Modes, testing and go-live checklist](#16-modes-testing-and-go-live-checklist)

---

## 1. Design principles

1. **AI only where it adds value.** The LLM reads announcements and returns a structured news score. Scanning, indicator maths, rule evaluation, risk checks and order placement are deterministic code.
2. **The risk manager is never AI.** Every order passes through fixed rules in code. If the LLM misreads something, the rules still protect capital.
3. **Calculate on candle close, not on every tick.** Indicators and rules run only when a candle closes. This removes intra-candle noise and makes backtests match live behaviour.
4. **Event-driven.** Modules talk through a typed event bus. Each module can be tested alone and replayed from logs.
5. **Same code for backtest, paper and live.** Only the data source and broker adapter change.
6. **Everything is logged.** Every tick batch, candle, signal, risk decision, order and exit is persisted.
7. **Flat by end of day.** All positions are squared off by 15:15 IST.

---

## 2. Architecture

```
 ┌──────────────┐   ┌──────────────────┐   ┌──────────────────────┐
 │ Kite ticker  │   │ NSE data         │   │ NSE/BSE announcements│
 │ (WebSocket)  │   │ pre-open, active │   │ (RSS / JSON)         │
 └──────┬───────┘   └────────┬─────────┘   └──────────┬───────────┘
        │                    │                        │
        │                    ▼                        ▼
        │           ┌─────────────────┐     ┌───────────────────┐
        │           │ Scanner (code)  │     │ News agent (LLM)  │
        │           │ → watchlist     │     │ → NewsScore       │
        │           └────────┬────────┘     └─────────┬─────────┘
        ▼                    │ subscribe              │
 ┌──────────────┐            │                        │
 │ Candle       │◄───────────┘                        │
 │ builder      │                                     │
 └──────┬───────┘                                     │
        │ candle.closed                               │
        ▼                                             │
 ┌──────────────┐                                     │
 │ Indicators   │                                     │
 └──────┬───────┘                                     │
        │ indicators.updated                          │
        ▼                                             │
 ┌──────────────────────────────────────┐             │
 │ Signal engine (rules + news gate)    │◄────────────┘
 └──────┬───────────────────────────────┘
        │ signal.created
        ▼
 ┌──────────────────────────────────────┐
 │ Risk manager (fixed rules, NO AI)    │
 └──────┬───────────────────────────────┘
        │ risk.approved
        ▼
 ┌──────────────────────────────────────┐
 │ Execution + position monitor         │
 └──────────────────────────────────────┘
```

| Module | Type | Input | Output |
|---|---|---|---|
| `scanner` | Code | Most active, pre-open, fundamentals, news | `Watchlist` |
| `market-data` | Code | Kite ticks | `Candle` (5m, 15m), daily history |
| `indicators` | Code | Closed candles | `IndicatorSnapshot` |
| `news-agent` | LLM | Announcements | `NewsScore` |
| `signal-engine` | Code | Indicators + news scores | `Signal` |
| `risk-manager` | Code only | `Signal` + account state | `RiskDecision` |
| `execution` | Code | Approved signal | `Order`, `Position` |
| `logger` | Code | All events | DB rows |

---

## 3. Daily schedule (IST)

| Time | Job | Module |
|---|---|---|
| 08:00 | Refresh Kite access token (manual login flow), load instrument master | `auth`, `market-data` |
| 08:15 | Load previous day's most-active list, ASM/GSM lists, results calendar | `scanner` |
| 08:30 | Load daily candles (last 60 days) for the universe via historical API | `market-data` |
| 08:30 → | News agent starts polling announcements | `news-agent` |
| 09:00–09:12 | Read pre-open data, compute gap % and order imbalance | `scanner` |
| 09:12 | Finalise watchlist (5–6 stocks), subscribe ticker in `full` mode | `scanner`, `market-data` |
| 09:15 | Market open. Candle builder starts | `market-data` |
| 09:15–09:30 | Warm-up: build candles, no entries (opening volatility) | `signal-engine` |
| 09:30–14:45 | Entries allowed | `signal-engine` |
| 14:45 | No new entries | `risk-manager` |
| 15:15 | Square off all positions | `execution` |
| 15:35 | Daily report: trades, P&L, rejected signals, errors | `reporting` |

Jobs are scheduled with `node-cron` using the `Asia/Kolkata` timezone. Check the NSE holiday calendar before starting.

---

## 4. Core types and event bus

### 4.1 Shared types

```ts
// src/types/core.ts
export type Exchange = "NSE" | "BSE";
export type Side = "BUY" | "SELL";
export type Timeframe = "5m" | "15m" | "1d";

export interface Instrument {
  instrumentToken: number;   // Kite numeric token
  tradingSymbol: string;     // e.g. "ICICIBANK"
  exchange: Exchange;
  tickSize: number;          // e.g. 0.05
  lotSize: number;           // 1 for equity
}

export interface Candle {
  symbol: string;
  timeframe: Timeframe;
  start: Date;               // bucket start, IST-aligned
  end: Date;                 // start + interval
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;            // volume traded inside this bucket
  vwapNumerator: number;     // Σ(price × qty) inside bucket, for VWAP
  tickCount: number;
  closed: boolean;
}
```

### 4.2 Event bus

A small typed wrapper over Node's `EventEmitter`. Every event is also written to `event_log`.

```ts
// src/bus/events.ts
export interface BusEvents {
  "tick":               NormalizedTick;
  "candle.closed":      Candle;
  "indicators.updated": IndicatorSnapshot;
  "news.scored":        NewsScore;
  "signal.created":     Signal;
  "risk.approved":      { signal: Signal; decision: RiskDecision };
  "risk.rejected":      { signal: Signal; decision: RiskDecision };
  "order.updated":      Order;
  "position.closed":    Position;
  "killswitch.tripped": { reason: string; at: Date };
}

// src/bus/bus.ts
import { EventEmitter } from "node:events";
export class Bus {
  private ee = new EventEmitter();
  emit<K extends keyof BusEvents>(e: K, p: BusEvents[K]) { this.ee.emit(e, p); }
  on<K extends keyof BusEvents>(e: K, fn: (p: BusEvents[K]) => void) { this.ee.on(e, fn); }
}
```

---

## 5. Database schema

PostgreSQL (or SQLite for a single machine). Prices are stored as `NUMERIC(12,2)`, times as `TIMESTAMPTZ`.

```sql
CREATE TABLE instruments (
  instrument_token  BIGINT PRIMARY KEY,
  trading_symbol    TEXT NOT NULL,
  exchange          TEXT NOT NULL,
  tick_size         NUMERIC(8,2) NOT NULL,
  lot_size          INT NOT NULL DEFAULT 1,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE fundamentals (
  symbol              TEXT PRIMARY KEY,
  market_cap_cr       NUMERIC,
  debt_to_equity      NUMERIC,
  roe_pct             NUMERIC,
  profit_growth_3y    NUMERIC,
  promoter_pledge_pct NUMERIC,
  in_asm_gsm          BOOLEAN NOT NULL DEFAULT false,
  passes_filter       BOOLEAN NOT NULL,
  as_of               DATE NOT NULL
);

CREATE TABLE watchlist (
  trade_date   DATE NOT NULL,
  symbol       TEXT NOT NULL,
  sources      TEXT[] NOT NULL,          -- {'most_active','pre_open','news'}
  score        NUMERIC NOT NULL,
  gap_pct      NUMERIC,
  rel_volume   NUMERIC,
  PRIMARY KEY (trade_date, symbol)
);

CREATE TABLE candles (
  symbol     TEXT NOT NULL,
  timeframe  TEXT NOT NULL,              -- '5m' | '15m' | '1d'
  start_ts   TIMESTAMPTZ NOT NULL,
  open       NUMERIC(12,2) NOT NULL,
  high       NUMERIC(12,2) NOT NULL,
  low        NUMERIC(12,2) NOT NULL,
  close      NUMERIC(12,2) NOT NULL,
  volume     BIGINT NOT NULL,
  PRIMARY KEY (symbol, timeframe, start_ts)
);

CREATE TABLE indicator_snapshots (
  symbol     TEXT NOT NULL,
  timeframe  TEXT NOT NULL,
  ts         TIMESTAMPTZ NOT NULL,
  vwap       NUMERIC(12,2),
  ema9       NUMERIC(12,2),
  ema20      NUMERIC(12,2),
  rsi14      NUMERIC(6,2),
  vol_sma20  NUMERIC,
  PRIMARY KEY (symbol, timeframe, ts)
);

CREATE TABLE announcements (
  id            TEXT PRIMARY KEY,        -- hash of exchange + symbol + time + subject
  exchange      TEXT NOT NULL,
  symbol        TEXT,
  subject       TEXT NOT NULL,
  body          TEXT,
  attachment_url TEXT,
  published_at  TIMESTAMPTZ NOT NULL,
  fetched_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE news_scores (
  announcement_id TEXT PRIMARY KEY REFERENCES announcements(id),
  symbol        TEXT NOT NULL,
  category      TEXT NOT NULL,
  sentiment     NUMERIC(4,2) NOT NULL,   -- -1.00 .. +1.00
  impact        TEXT NOT NULL,           -- LOW | MEDIUM | HIGH
  confidence    NUMERIC(3,2) NOT NULL,   -- 0 .. 1
  summary       TEXT NOT NULL,
  model         TEXT NOT NULL,
  raw_response  JSONB NOT NULL,
  scored_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE signals (
  id          UUID PRIMARY KEY,
  symbol      TEXT NOT NULL,
  side        TEXT NOT NULL,
  entry       NUMERIC(12,2) NOT NULL,
  stop_loss   NUMERIC(12,2) NOT NULL,
  target      NUMERIC(12,2) NOT NULL,
  rules       JSONB NOT NULL,            -- RuleResult[]
  news_score  NUMERIC(4,2),
  created_at  TIMESTAMPTZ NOT NULL
);

CREATE TABLE risk_decisions (
  signal_id   UUID PRIMARY KEY REFERENCES signals(id),
  approved    BOOLEAN NOT NULL,
  quantity    INT,
  checks      JSONB NOT NULL,            -- RiskCheckResult[]
  decided_at  TIMESTAMPTZ NOT NULL
);

CREATE TABLE orders (
  id               UUID PRIMARY KEY,
  signal_id        UUID REFERENCES signals(id),
  broker_order_id  TEXT,
  symbol           TEXT NOT NULL,
  side             TEXT NOT NULL,
  kind             TEXT NOT NULL,        -- ENTRY | STOP | TARGET | SQUARE_OFF
  order_type       TEXT NOT NULL,        -- LIMIT | MARKET | SL | SL-M
  quantity         INT NOT NULL,
  price            NUMERIC(12,2),
  trigger_price    NUMERIC(12,2),
  status           TEXT NOT NULL,
  filled_qty       INT NOT NULL DEFAULT 0,
  avg_price        NUMERIC(12,2),
  created_at       TIMESTAMPTZ NOT NULL,
  updated_at       TIMESTAMPTZ NOT NULL
);

CREATE TABLE positions (
  id           UUID PRIMARY KEY,
  signal_id    UUID REFERENCES signals(id),
  symbol       TEXT NOT NULL,
  side         TEXT NOT NULL,
  quantity     INT NOT NULL,
  entry_price  NUMERIC(12,2) NOT NULL,
  stop_loss    NUMERIC(12,2) NOT NULL,
  target       NUMERIC(12,2) NOT NULL,
  exit_price   NUMERIC(12,2),
  exit_reason  TEXT,                     -- STOP | TARGET | SQUARE_OFF | KILL_SWITCH | NEWS
  pnl          NUMERIC(12,2),
  opened_at    TIMESTAMPTZ NOT NULL,
  closed_at    TIMESTAMPTZ
);

CREATE TABLE daily_state (
  trade_date      DATE PRIMARY KEY,
  starting_capital NUMERIC(14,2) NOT NULL,
  realized_pnl    NUMERIC(14,2) NOT NULL DEFAULT 0,
  trades_taken    INT NOT NULL DEFAULT 0,
  kill_switch     BOOLEAN NOT NULL DEFAULT false,
  kill_reason     TEXT
);

CREATE TABLE event_log (
  id      BIGSERIAL PRIMARY KEY,
  ts      TIMESTAMPTZ NOT NULL DEFAULT now(),
  event   TEXT NOT NULL,
  payload JSONB NOT NULL
);
```

Raw ticks are not stored in the database by default (too many rows). Write them to a daily newline-delimited JSON file (`data/ticks/2026-12-17.ndjson`) so a day can be replayed exactly.

---

## 6. Scanner and watchlist

### 6.1 Sources

1. **Previous day's most-active securities** by traded volume and value.
2. **Pre-open session (09:00–09:15):** gap % versus previous close, buy/sell quantity imbalance.
3. **News of the day:** symbols with a `NewsScore` of `impact >= MEDIUM` since the previous close.

### 6.2 Filters

```ts
// src/scanner/filters.ts
export interface ScanCandidate {
  symbol: string;
  sources: Array<"most_active" | "pre_open" | "news">;
  prevClose: number;
  preOpenPrice?: number;
  gapPct?: number;          // (preOpen - prevClose) / prevClose * 100
  relVolume: number;        // yesterday volume / 20-day avg volume
  avgRangePct: number;      // 10-day avg of (high - low) / close * 100
  newsImpact?: "LOW" | "MEDIUM" | "HIGH";
}

export const passesHardFilters = (c: ScanCandidate, f: Fundamentals, cfg: ScannerConfig) =>
  cfg.universe.has(c.symbol) &&           // Nifty 50 / Nifty 100
  !f.inAsmGsm &&
  f.passesFilter &&                       // light fundamental filter
  c.prevClose >= cfg.minPrice &&          // no penny stocks
  c.avgRangePct >= cfg.minAvgRangePct;    // e.g. 1.5–2%
```

**Light fundamental filter** (computed weekly, stored in `fundamentals.passes_filter`): market cap above a floor, debt-to-equity below a ceiling, no losses in the last N quarters, promoter pledge below a threshold, not in ASM/GSM. This removes weak or manipulated stocks; it does not try to value them.

### 6.3 Ranking

```ts
score = 0.35 * norm(relVolume)
      + 0.25 * norm(|gapPct|)
      + 0.20 * norm(avgRangePct)
      + 0.20 * newsBoost          // HIGH = 1, MEDIUM = 0.5, else 0
```

Take the top **5–6** symbols. Write them to `watchlist` and subscribe the ticker.

Tips such as "buy at X, sell at Y" are never an input.

---

## 7. Market data: ticks to candles

### 7.1 Raw tick (Kite ticker, `full` mode)

The Kite ticker sends binary packets that the SDK decodes into objects. The shape below is approximate; confirm field names against the SDK version you install.

```ts
// src/market-data/kiteTick.ts
export interface KiteFullTick {
  instrument_token: number;
  tradable: boolean;
  mode: "full";
  last_price: number;
  last_traded_quantity: number;
  average_traded_price: number;   // exchange's day VWAP
  volume_traded: number;          // CUMULATIVE day volume
  total_buy_quantity: number;
  total_sell_quantity: number;
  ohlc: { open: number; high: number; low: number; close: number }; // close = prev day close
  change: number;
  last_trade_time: Date;
  exchange_timestamp: Date;
  depth: {
    buy:  Array<{ quantity: number; price: number; orders: number }>;
    sell: Array<{ quantity: number; price: number; orders: number }>;
  };
}
```

### 7.2 Normalised tick

The adapter converts the broker format to an internal one, so the rest of the code never depends on Kite.

```ts
// src/types/tick.ts
export interface NormalizedTick {
  symbol: string;
  ts: Date;                 // exchange_timestamp (never local clock)
  price: number;            // last_price
  cumVolume: number;        // volume_traded
  dayVwap: number;          // average_traded_price
  bestBid?: number;
  bestAsk?: number;
  buyQty: number;
  sellQty: number;
}
```

### 7.3 Candle builder algorithm

Key points:

- **Bucketing:** `bucketStart = floor((ts - 09:15) / interval) * interval + 09:15`, in IST. Candles align to the market open, so 5m candles are 09:15, 09:20, ... and 15m candles are 09:15, 09:30, ...
- **Volume:** `volume_traded` is cumulative. Candle volume = `cumVolume - lastCumVolume`. Ignore negative deltas (feed reset).
- **Closing a candle:** a candle closes when (a) a tick arrives in a later bucket, or (b) a timer fires at `bucketEnd + graceMs` (e.g. 1500 ms) for illiquid moments with no tick. This guarantees `candle.closed` is emitted on time.
- **Empty bucket:** if no tick arrived in a whole bucket, emit a flat candle (`O=H=L=C=previous close`, `volume=0`).
- **15m from 5m:** build 15m candles by aggregating three closed 5m candles, which keeps both timeframes consistent.
- **Late ticks:** a tick with `ts` earlier than the current open bucket is dropped and counted in metrics.

```ts
// src/market-data/candleBuilder.ts
export class CandleBuilder {
  private open = new Map<string, Candle>();        // symbol -> current 5m candle
  private lastCumVol = new Map<string, number>();

  constructor(private bus: Bus, private intervalMs = 5 * 60_000, private graceMs = 1500) {}

  onTick(t: NormalizedTick) {
    const start = bucketStart(t.ts, this.intervalMs);       // IST, aligned to 09:15
    let c = this.open.get(t.symbol);

    if (c && start.getTime() > c.start.getTime()) {          // new bucket -> close old
      this.close(c);
      c = undefined;
    }
    if (c && start.getTime() < c.start.getTime()) return;   // late tick, drop

    const prevCum = this.lastCumVol.get(t.symbol) ?? t.cumVolume;
    const qty = Math.max(0, t.cumVolume - prevCum);
    this.lastCumVol.set(t.symbol, t.cumVolume);

    if (!c) {
      c = { symbol: t.symbol, timeframe: "5m", start, end: new Date(start.getTime() + this.intervalMs),
            open: t.price, high: t.price, low: t.price, close: t.price,
            volume: 0, vwapNumerator: 0, tickCount: 0, closed: false };
      this.open.set(t.symbol, c);
      this.scheduleClose(c);
    }
    c.high = Math.max(c.high, t.price);
    c.low = Math.min(c.low, t.price);
    c.close = t.price;
    c.volume += qty;
    c.vwapNumerator += t.price * qty;
    c.tickCount++;
  }

  private scheduleClose(c: Candle) {
    const delay = c.end.getTime() + this.graceMs - Date.now();
    setTimeout(() => { if (!c.closed) this.close(c); }, Math.max(0, delay));
  }

  private close(c: Candle) {
    c.closed = true;
    this.open.delete(c.symbol);
    this.bus.emit("candle.closed", c);
  }
}
```

In backtest and replay modes the timer is replaced by a simulated clock driven by tick timestamps.

### 7.4 Daily candles

Loaded once in the morning from the Kite historical API (last 60 trading days) and stored in `candles` with `timeframe = '1d'`. Used for daily trend, support and resistance, 20-day average volume and average range.

---

## 8. Indicators

All indicators are incremental: each new closed candle updates the state in O(1), with no recalculation over the full history.

```ts
// src/types/indicators.ts
export interface IndicatorSnapshot {
  symbol: string;
  timeframe: Timeframe;
  ts: Date;                 // candle end
  close: number;
  vwap: number;             // session VWAP (resets at 09:15)
  ema9: number;
  ema20: number;
  rsi14: number;
  volume: number;
  volSma20: number;         // average volume of the same timeframe
  ready: boolean;           // false until enough candles for warm-up
}
```

| Indicator | Formula | Notes |
|---|---|---|
| **VWAP** | `Σ(price × qty) / Σ(qty)` from 09:15 | Accumulate `vwapNumerator` and `volume` from each candle. Resets daily. Cross-check with `average_traded_price` from the tick. |
| **EMA(n)** | `k = 2/(n+1)`; `ema = close × k + prevEma × (1 − k)` | Seed with SMA of first n closes. Seed intraday EMAs with the previous day's last candles so they are ready at 09:15. |
| **RSI(14)** | Wilder's smoothing: `avgGain = (prevAvgGain × 13 + gain) / 14`, same for loss; `RSI = 100 − 100 / (1 + avgGain/avgLoss)` | Also seed from previous-day candles. |
| **Volume SMA(20)** | Rolling mean of last 20 candle volumes | Compare current candle volume with this. |

```ts
// src/indicators/ema.ts
export class Ema {
  private value?: number; private seed: number[] = [];
  constructor(private n: number) {}
  update(close: number): number | undefined {
    if (this.value === undefined) {
      this.seed.push(close);
      if (this.seed.length === this.n) this.value = this.seed.reduce((a, b) => a + b) / this.n;
      return this.value;
    }
    const k = 2 / (this.n + 1);
    return (this.value = close * k + this.value * (1 - k));
  }
}
```

**Daily support and resistance:** pivot highs and lows on daily candles (a high higher than the 2 days on each side), plus previous day high, low and close. Store as an array of price levels per symbol for the day.

---

## 9. News agent

### 9.1 Pipeline

```
poll RSS (every 2–3 min)
   → parse items
   → dedupe (hash of exchange+symbol+time+subject)
   → map to symbol (scrip code / ISIN → trading symbol)
   → relevance filter (universe only; skip routine filings)
   → fetch attachment text if useful (PDF → text, truncate)
   → LLM call with structured-output prompt
   → validate JSON (zod)
   → store NewsScore, emit "news.scored"
```

**Routine filings skipped without an LLM call** (keyword list): trading window closure, loss of share certificate, compliance certificate, newspaper publication, investor meet intimation without numbers. This cuts cost and noise.

### 9.2 Announcement type

```ts
// src/types/news.ts
export interface Announcement {
  id: string;
  exchange: Exchange;
  symbol: string;
  companyName: string;
  subject: string;
  body?: string;
  attachmentText?: string;     // first ~4,000 words of the PDF
  publishedAt: Date;
}

export type NewsCategory =
  | "RESULTS" | "ORDER_WIN" | "LEGAL" | "REGULATORY" | "MANAGEMENT"
  | "CORPORATE_ACTION" | "DEAL" | "RATING" | "OTHER";

export interface NewsScore {
  announcementId: string;
  symbol: string;
  category: NewsCategory;
  sentiment: number;           // -1.0 .. +1.0
  impact: "LOW" | "MEDIUM" | "HIGH";
  confidence: number;          // 0 .. 1
  keyFacts: string[];          // numbers the model relied on
  summary: string;             // one sentence
  publishedAt: Date;
  scoredAt: Date;
}
```

### 9.3 How sentiment and impact are decided

Yes: the announcement text is placed into a prompt and the LLM returns structured JSON. To make the scores consistent, the prompt gives the model an explicit rubric and the context it cannot know by itself (company size).

**Impact rubric (given to the model):**

| Impact | Guide |
|---|---|
| HIGH | Order or deal worth more than ~5% of annual revenue; results with large surprise in profit or revenue; regulatory ban, SEBI order, fraud allegation, default; court ruling with large financial effect; CEO/CFO sudden exit |
| MEDIUM | Order worth 1–5% of revenue; results roughly in line with clear trend change; rating change; capacity expansion; mid-size acquisition |
| LOW | Small orders; routine updates; clarifications; events with no clear financial effect |

To help the model judge size, pass `marketCapCr` and `annualRevenueCr` from the `fundamentals` table.

### 9.4 Prompt

**System prompt**

```text
You are an equity news analyst for Indian listed companies. You read one
stock-exchange announcement and classify its likely short-term (same-day)
effect on the company's share price.

Rules:
- Use only the information in the announcement and the company context given.
  Do not use outside knowledge about the company or market rumours.
- Judge size relative to the company: compare money amounts with the annual
  revenue and market cap provided.
- If the announcement is routine, procedural or unclear, use impact "LOW",
  sentiment near 0, and a low confidence.
- Do not give trading advice. Output only the JSON object described.

Impact guide:
- HIGH: order/deal > ~5% of annual revenue; large results surprise;
  regulatory ban, SEBI/court order with large financial effect; fraud or
  default; sudden exit of CEO/CFO.
- MEDIUM: order/deal 1–5% of revenue; results with a clear trend change;
  rating change; capacity expansion; mid-size acquisition.
- LOW: everything else.

Sentiment: -1.0 (very negative) to +1.0 (very positive), 0 = neutral.
Confidence: 0 to 1, how sure you are given the text.
```

**User prompt template**

```text
Company: {{companyName}} ({{symbol}}, {{exchange}})
Market cap: ₹{{marketCapCr}} crore
Annual revenue (last FY): ₹{{annualRevenueCr}} crore
Published: {{publishedAt}}

Subject: {{subject}}

Announcement text:
"""
{{body}}
{{attachmentText}}
"""

Return JSON with exactly these fields:
{
  "category": "RESULTS" | "ORDER_WIN" | "LEGAL" | "REGULATORY" | "MANAGEMENT" |
              "CORPORATE_ACTION" | "DEAL" | "RATING" | "OTHER",
  "sentiment": number,        // -1.0 .. 1.0
  "impact": "LOW" | "MEDIUM" | "HIGH",
  "confidence": number,       // 0 .. 1
  "key_facts": string[],      // up to 5 short facts with numbers, copied from the text
  "summary": string           // one sentence
}
```

Text inside the announcement is treated as data. Wrap it in delimiters, as above, and never let it change the instructions.

### 9.5 Validation and safety

```ts
// src/news-agent/schema.ts
import { z } from "zod";
export const LlmNewsSchema = z.object({
  category: z.enum(["RESULTS","ORDER_WIN","LEGAL","REGULATORY","MANAGEMENT",
                    "CORPORATE_ACTION","DEAL","RATING","OTHER"]),
  sentiment: z.number().min(-1).max(1),
  impact: z.enum(["LOW","MEDIUM","HIGH"]),
  confidence: z.number().min(0).max(1),
  key_facts: z.array(z.string()).max(5),
  summary: z.string().max(300),
});
```

- Use temperature 0 and the provider's JSON / structured-output mode.
- On invalid JSON: retry once, then store as `impact: LOW, sentiment: 0, confidence: 0`.
- Time out after ~20 s. A slow LLM must never block the signal engine.
- Store the raw response for audit.

### 9.6 Using the score: effective news score

A news score fades over time. The signal engine reads one number per symbol:

```ts
const impactWeight = { LOW: 0.3, MEDIUM: 0.6, HIGH: 1.0 };
const halfLifeMin = 90;

export function effectiveNewsScore(scores: NewsScore[], now: Date): number {
  let s = 0;
  for (const n of scores) {
    const ageMin = (now.getTime() - n.publishedAt.getTime()) / 60_000;
    const decay = Math.pow(0.5, ageMin / halfLifeMin);
    s += n.sentiment * impactWeight[n.impact] * n.confidence * decay;
  }
  return Math.max(-1, Math.min(1, s));
}
```

---

## 10. Signal engine

### 10.1 Working pattern

The signal engine is **event-driven** and runs **once per symbol per closed 5m candle**. It keeps a small state machine per symbol.

```
                 rules pass
   ┌──────┐   ───────────────►  ┌──────────┐   risk approved   ┌─────────────┐
   │ IDLE │                     │ SIGNALED │ ────────────────► │ IN_POSITION │
   └──┬───┘ ◄────────────────── └──────────┘                   └──────┬──────┘
      ▲      risk rejected / signal expired                           │ exit
      │                                                               ▼
      │                         cooldown elapsed               ┌──────────┐
      └─────────────────────────────────────────────────────── │ COOLDOWN │
                                                               └──────────┘
```

- Only `IDLE` symbols can create a new signal.
- `COOLDOWN` (e.g. 3 candles) prevents re-entering right after a stop-out.
- A signal expires if not approved and filled within 1 candle.

### 10.2 Flow on each `candle.closed` (5m)

1. Skip if the symbol is not `IDLE`, the time is outside 09:30–14:45, or indicators are not `ready`.
2. Load the latest snapshots: 5m, 15m (last closed), daily context.
3. Determine **direction bias** from daily + 15m (LONG, SHORT or NONE). NONE → stop.
4. Evaluate every rule for that direction. Each rule returns a `RuleResult`.
5. If any **required** rule fails → stop (log the failed rules for later analysis).
6. Apply the **news gate**.
7. Compute entry, stop loss and target.
8. Emit `signal.created` and move to `SIGNALED`.

### 10.3 Types

```ts
// src/types/signal.ts
export interface RuleResult {
  id: string;            // e.g. "VWAP_SIDE"
  passed: boolean;
  required: boolean;
  detail: string;        // e.g. "close 1012.4 > vwap 1008.9"
}

export interface SignalContext {
  symbol: string;
  now: Date;
  m5: IndicatorSnapshot;
  m15: IndicatorSnapshot;
  daily: DailyContext;   // trend, support/resistance levels, prev high/low
  recent5m: Candle[];    // last N closed 5m candles
  newsScore: number;     // effective news score, -1..1
}

export interface Signal {
  id: string;
  symbol: string;
  side: Side;
  entry: number;
  stopLoss: number;
  target: number;
  riskPerShare: number;  // |entry - stopLoss|
  rewardRisk: number;
  rules: RuleResult[];
  newsScore: number;
  createdAt: Date;
  expiresAt: Date;
}
```

### 10.4 Rules (LONG shown; SHORT is the mirror)

Each rule is a pure function, so it is easy to unit test and to backtest.

| ID | Required | Rule (LONG) |
|---|---|---|
| `DAILY_TREND` | Yes | Daily close > daily EMA20, or price above the nearest daily support with room to the next resistance |
| `M15_TREND` | Yes | 15m EMA9 > EMA20 and 15m close > 15m VWAP |
| `VWAP_SIDE` | Yes | 5m close > VWAP (longs only above VWAP) |
| `EMA_CONFIRM` | Yes | 5m EMA9 > EMA20 |
| `VOLUME_CONFIRM` | Yes | 5m candle volume ≥ 1.5 × volSma20 |
| `RSI_NOT_EXTREME` | Yes | 5m RSI14 < 70 (for shorts: > 30) |
| `ROOM_TO_RESISTANCE` | Yes | Distance to next daily resistance ≥ 1.5 × risk per share |
| `TRIGGER` | Yes | Entry trigger: 5m close breaks above the high of the previous 3 candles, or a pullback to VWAP/EMA9 that closes back up |

```ts
// src/signal-engine/rules.ts
type Rule = (ctx: SignalContext, side: Side) => RuleResult;

export const vwapSide: Rule = (c, side) => {
  const ok = side === "BUY" ? c.m5.close > c.m5.vwap : c.m5.close < c.m5.vwap;
  return { id: "VWAP_SIDE", passed: ok, required: true,
           detail: `close ${c.m5.close} vs vwap ${c.m5.vwap.toFixed(2)}` };
};

export const volumeConfirm: Rule = (c) => {
  const ratio = c.m5.volume / c.m5.volSma20;
  return { id: "VOLUME_CONFIRM", passed: ratio >= 1.5, required: true,
           detail: `vol ratio ${ratio.toFixed(2)}` };
};

export const ALL_RULES: Rule[] = [dailyTrend, m15Trend, vwapSide, emaConfirm,
                                  volumeConfirm, rsiNotExtreme, roomToResistance, trigger];
```

### 10.5 News gate

```ts
function newsGate(side: Side, news: number): { allow: boolean; reason: string } {
  if (side === "BUY"  && news <= -0.3) return { allow: false, reason: "negative news" };
  if (side === "SELL" && news >=  0.3) return { allow: false, reason: "positive news" };
  return { allow: true, reason: "ok" };
}
```

News can only **block** a trade in this version; it never creates one on its own. This keeps the LLM out of the decision to enter.

### 10.6 Entry, stop loss and target

```ts
function buildLevels(c: SignalContext, side: Side, cfg: StrategyConfig) {
  const entry = c.m5.close;
  const swing = side === "BUY"
    ? Math.min(...c.recent5m.slice(-3).map(x => x.low))
    : Math.max(...c.recent5m.slice(-3).map(x => x.high));
  const buffer = entry * 0.001;                       // 0.1% buffer
  const stopLoss = side === "BUY" ? swing - buffer : swing + buffer;
  const risk = Math.abs(entry - stopLoss);
  const target = side === "BUY" ? entry + cfg.rewardRisk * risk
                                : entry - cfg.rewardRisk * risk;   // default 2R
  return { entry: roundToTick(entry), stopLoss: roundToTick(stopLoss),
           target: roundToTick(target), riskPerShare: risk };
}
```

---

## 11. Risk manager

### 11.1 Objective

Protect capital. The risk manager decides **whether** a signal may become an order and **how many shares**. It never decides direction or timing. It is plain code with fixed limits that only a human changes.

### 11.2 State it tracks

```ts
// src/types/risk.ts
export interface AccountState {
  capital: number;              // starting capital for the day
  availableMargin: number;      // from broker
  realizedPnl: number;
  unrealizedPnl: number;
  openPositions: Position[];
  tradesToday: number;
  lossesInARow: number;
  killSwitch: boolean;
  lastStopOutAt: Record<string, Date>;  // per symbol
}

export interface RiskCheckResult { id: string; passed: boolean; detail: string; }

export interface RiskDecision {
  signalId: string;
  approved: boolean;
  quantity: number;             // 0 when rejected
  checks: RiskCheckResult[];
  decidedAt: Date;
}
```

### 11.3 Sample fixed rules

| ID | Rule | Example value |
|---|---|---|
| `KILL_SWITCH` | Reject everything if the kill switch is on | — |
| `DAILY_LOSS_LIMIT` | Realized + unrealized loss ≥ limit → trip kill switch, reject | 2% of capital |
| `MAX_TRADES_DAY` | Trades taken today < limit | 5 |
| `MAX_OPEN_POSITIONS` | Open positions < limit | 2 |
| `ONE_POSITION_PER_SYMBOL` | No existing position in this symbol | — |
| `LOSS_STREAK` | Consecutive losses < limit, else pause for the day | 3 |
| `TIME_WINDOW` | Now between entry start and cut-off | 09:30–14:45 |
| `STOP_LOSS_PRESENT` | Stop loss exists and is on the correct side of entry | — |
| `MIN_STOP_DISTANCE` | Risk per share ≥ min % of price (avoid noise stops) | 0.3% |
| `MAX_STOP_DISTANCE` | Risk per share ≤ max % of price | 1.5% |
| `MIN_REWARD_RISK` | Reward/risk ≥ minimum | 1.5 |
| `RISK_PER_TRADE` | Quantity sized so loss at stop ≤ limit | 1% of capital |
| `MAX_POSITION_VALUE` | Entry × qty ≤ cap | 25% of capital |
| `MARGIN_AVAILABLE` | Required margin ≤ available margin | — |
| `PRICE_SANITY` | Entry within 0.5% of last traded price | 0.5% |
| `SPREAD_CHECK` | (ask − bid) / price ≤ limit | 0.1% |
| `CIRCUIT_CHECK` | Price not near upper/lower circuit | 2% away |
| `ASM_GSM` | Symbol not in ASM/GSM lists | — |
| `HIGH_IMPACT_NEWS` | No HIGH-impact news against the side in the last 30 min | — |
| `SIGNAL_FRESH` | Signal not expired | 1 candle |
| `COOLDOWN` | Not stopped out on this symbol in last N minutes | 15 min |

### 11.4 Position sizing

```ts
export function positionSize(s: Signal, a: AccountState, cfg: RiskConfig): number {
  const riskBudget = a.capital * cfg.riskPerTradePct;                // e.g. 1%
  const byRisk = Math.floor(riskBudget / s.riskPerShare);
  const byValue = Math.floor((a.capital * cfg.maxPositionValuePct) / s.entry);
  const byMargin = Math.floor(a.availableMargin / (s.entry * cfg.marginFactor));
  return Math.max(0, Math.min(byRisk, byValue, byMargin));
}
```

Example: capital ₹2,00,000, risk 1% = ₹2,000. Entry ₹1,000, stop ₹992 → risk ₹8/share → 250 shares by risk. Max position value 25% = ₹50,000 → 50 shares. Final quantity = **50**.

### 11.5 Evaluation

```ts
// src/risk-manager/riskManager.ts
export class RiskManager {
  constructor(private cfg: RiskConfig, private bus: Bus) {}

  evaluate(signal: Signal, acct: AccountState, mkt: MarketSnapshot): RiskDecision {
    const checks: RiskCheckResult[] = RISK_CHECKS.map(chk => chk(signal, acct, mkt, this.cfg));
    const qty = positionSize(signal, acct, this.cfg);
    checks.push({ id: "QTY_POSITIVE", passed: qty > 0, detail: `qty ${qty}` });

    const approved = checks.every(c => c.passed);
    const decision = { signalId: signal.id, approved, quantity: approved ? qty : 0,
                       checks, decidedAt: new Date() };
    this.bus.emit(approved ? "risk.approved" : "risk.rejected", { signal, decision });
    return decision;
  }

  onPnlUpdate(acct: AccountState) {
    const loss = -(acct.realizedPnl + acct.unrealizedPnl);
    if (!acct.killSwitch && loss >= acct.capital * this.cfg.dailyLossLimitPct) {
      acct.killSwitch = true;
      this.bus.emit("killswitch.tripped", { reason: "daily loss limit", at: new Date() });
      // execution listens: cancel open orders, square off all positions
    }
  }
}
```

Rules are checked **all at once** (not stop-at-first-failure) so every rejection shows every failed check in the log.

**Kill switch** triggers: daily loss limit, loss streak, repeated order rejections from the broker, WebSocket down for more than 60 s with open positions, or a manual flag file / CLI command. Once tripped, it stays on until the next trading day.

---

## 12. Order execution and position monitor

Kept short; the important logic lives in the risk manager.

- **Entry:** LIMIT order at `entry` (or a marketable limit a few ticks away). Product `MIS` (intraday).
- **Protection:** immediately after the entry fills, place a stop-loss order (`SL-M` or `SL`) at `stopLoss`. Never hold a position without a live stop at the broker.
- **Target:** LIMIT order at `target`, or exit from the monitor when price reaches it. When one exit fills, cancel the other.
- **Unfilled entry:** cancel after one candle; the signal expires.
- **Position monitor:** listens to ticks for open positions; updates unrealized P&L for the risk manager; optional trailing stop to entry after 1R.
- **Square-off at 15:15:** cancel open orders, exit all positions at market.
- **Order updates:** use the Kite order-update postback/WebSocket stream; reconcile with `orders` and `positions` every minute.
- **Paper mode:** `PaperBroker` implements the same interface and simulates fills from the tick stream (fill when price crosses the limit, plus slippage).

```ts
export interface Broker {
  placeOrder(o: OrderRequest): Promise<{ brokerOrderId: string }>;
  cancelOrder(id: string): Promise<void>;
  getPositions(): Promise<BrokerPosition[]>;
  getMargins(): Promise<{ available: number }>;
}
```

---

## 13. Configuration

```ts
// src/config/strategy.ts
export const strategy = {
  timeframes: { trend: "1d", bias: "15m", entry: "5m" } as const,
  ema: { fast: 9, slow: 20 },
  rsi: { period: 14, overbought: 70, oversold: 30 },
  volume: { smaPeriod: 20, minRatio: 1.5 },
  rewardRisk: 2,
  cooldownCandles: 3,
  entryWindow: { start: "09:30", end: "14:45" },
  squareOff: "15:15",
};

// src/config/risk.ts   (human-edited only)
export const risk = {
  riskPerTradePct: 0.01,
  dailyLossLimitPct: 0.02,
  maxTradesPerDay: 5,
  maxOpenPositions: 2,
  maxLossStreak: 3,
  minStopPct: 0.003,
  maxStopPct: 0.015,
  minRewardRisk: 1.5,
  maxPositionValuePct: 0.25,
  maxSpreadPct: 0.001,
  priceSanityPct: 0.005,
  circuitBufferPct: 0.02,
  symbolCooldownMin: 15,
  marginFactor: 0.2,      // MIS margin as fraction of value; confirm with broker
};

// src/config/news.ts
export const news = {
  pollIntervalSec: 150,
  halfLifeMin: 90,
  blockThreshold: 0.3,
  llmTimeoutMs: 20_000,
  model: process.env.NEWS_MODEL,
};
```

All numbers above are examples. Tune them to your capital and backtest results.

Secrets (`KITE_API_KEY`, `KITE_API_SECRET`, `LLM_API_KEY`, `DATABASE_URL`) come from environment variables, never from code.

---

## 14. Tech stack and MCP

| Concern | Choice |
|---|---|
| Language | TypeScript (Node.js 20+), strict mode |
| Broker | Zerodha Kite Connect (`kiteconnect` npm package): REST, historical data, WebSocket ticker |
| Validation | `zod` |
| Database | PostgreSQL (or SQLite) with `drizzle-orm` or `kysely` |
| Scheduler | `node-cron` with `Asia/Kolkata` timezone |
| RSS / HTTP | `rss-parser`, `undici` |
| PDF text | `pdf-parse` |
| LLM | Any provider with structured JSON output |
| Logging | `pino` |
| Tests | `vitest` |

### MCP (optional)

MCP servers can give an LLM **read-only** context: quotes, holdings, positions, recent announcements. Useful for a future "explain today's trades" assistant or for richer news analysis.

Keep **order placement out of MCP**. Orders are placed only by the `execution` module, only after a `risk.approved` event. Do not expose any order-placing MCP tool to an LLM in this system.

---

## 15. Project structure

```
src/
  index.ts                 # wires modules to the bus, starts scheduler
  bus/
    bus.ts
    events.ts
  types/
    core.ts  tick.ts  indicators.ts  news.ts  signal.ts  risk.ts  order.ts
  config/
    strategy.ts  risk.ts  news.ts  scanner.ts
  db/
    schema.sql
    client.ts
    repositories/          # one file per table
  auth/
    kiteSession.ts         # daily access-token flow
  scanner/
    mostActive.ts  preOpen.ts  fundamentals.ts  filters.ts  rank.ts  watchlist.ts
  market-data/
    kiteTicker.ts          # raw Kite → NormalizedTick
    candleBuilder.ts
    aggregate15m.ts
    historical.ts
    tickRecorder.ts        # writes NDJSON for replay
  indicators/
    vwap.ts  ema.ts  rsi.ts  volumeSma.ts  levels.ts  engine.ts
  news-agent/
    rssPoller.ts  dedupe.ts  symbolMap.ts  routineFilter.ts
    attachment.ts  prompt.ts  schema.ts  scorer.ts  effectiveScore.ts
  signal-engine/
    stateMachine.ts  rules.ts  newsGate.ts  levels.ts  engine.ts
  risk-manager/
    checks.ts  positionSizer.ts  killSwitch.ts  riskManager.ts
  execution/
    broker.ts  kiteBroker.ts  paperBroker.ts  orders.ts
    positionMonitor.ts  squareOff.ts  reconcile.ts
  reporting/
    dailyReport.ts
  backtest/
    replay.ts              # feeds NDJSON ticks or historical candles through the same bus
tests/
  indicators/  signal-engine/  risk-manager/  news-agent/
```

---

## 16. Modes, testing and go-live checklist

### Modes

| Mode | Data | Broker | Clock |
|---|---|---|---|
| `backtest` | Historical candles | `PaperBroker` | Simulated |
| `replay` | Recorded NDJSON ticks | `PaperBroker` | Simulated |
| `paper` | Live ticks | `PaperBroker` | Real (default) |
| `live` | Live ticks | `KiteBroker` | Real |

`TRADING_MODE=paper` by default. `live` requires `TRADING_MODE=live` **and** `CONFIRM_LIVE=yes`.

### Testing

- **Indicators:** compare against a known library or spreadsheet values.
- **Candle builder:** replay a recorded day; compare candles with Kite historical 5m candles.
- **Rules and risk checks:** table-driven unit tests for every rule, including edge cases.
- **News agent:** a fixed set of ~50 real announcements with expected category and impact; run on every prompt change and track accuracy.
- **End-to-end:** replay several recorded days and check that no order was ever placed without a passing risk decision.

### Go-live checklist

- [ ] Backtest on several months of data, including bad days
- [ ] Paper trade for several weeks; review every rejected and accepted signal
- [ ] Confirm current SEBI and Zerodha rules for retail API algo trading
- [ ] Test kill switch, 15:15 square-off and manual stop
- [ ] Test WebSocket disconnect, API errors, LLM timeouts
- [ ] Verify every live position always has a stop-loss order at the broker
- [ ] Start live with the smallest quantity
