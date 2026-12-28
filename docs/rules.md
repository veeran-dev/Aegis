# Intraday Trading Rule Set (v1)

A complete, ordered rule set for the Intraday AI Trading System: when to trade at all, which setup to look for, exactly where to buy or sell short, where to put the stop loss, where to take profit, and when to exit early. Every rule is written so it can be coded as `if / else`, `switch` and loop logic in TypeScript.

> **Important:** These rules are a reasonable, commonly used starting point, not a proven edge. Every threshold here is a parameter to backtest and paper trade. Change one thing at a time and keep records (see `README-analytics.md`). This is not financial advice.

---

## Table of contents

1. [How the rules are organised](#1-how-the-rules-are-organised)
2. [Inputs and formulas](#2-inputs-and-formulas)
3. [Layer 0: Global gates (trade today at all?)](#3-layer-0-global-gates)
4. [Layer 1: Market regime (Nifty)](#4-layer-1-market-regime-nifty)
5. [Layer 2: Stock bias (daily + 15m)](#5-layer-2-stock-bias)
6. [Layer 3: Setups (where exactly to enter)](#6-layer-3-setups)
7. [Layer 4: Confirmation filters](#7-layer-4-confirmation-filters)
8. [Layer 5: Stop loss](#8-layer-5-stop-loss)
9. [Layer 6: Targets](#9-layer-6-targets)
10. [Layer 7: Trade management and exits](#10-layer-7-trade-management-and-exits)
11. [Conflict resolution and priorities](#11-conflict-resolution-and-priorities)
12. [Full decision flow (pseudocode)](#12-full-decision-flow)
13. [Worked examples](#13-worked-examples)
14. [Parameters](#14-parameters)
15. [Testing the rules](#15-testing-the-rules)

---

## 1. How the rules are organised

Rules are checked **top to bottom**. A trade happens only if every layer passes. Any layer can stop the process.

```
Layer 0  Global gates          → trade today? (time, kill switch, events)
Layer 1  Market regime (Nifty) → which direction is allowed today?
Layer 2  Stock bias            → LONG, SHORT or NONE for this stock
Layer 3  Setup                 → ORB / LEVEL_BREAKOUT / VWAP_PULLBACK
Layer 4  Confirmation          → volume, RSI, room to next level, news
Layer 5  Stop loss             → structure stop, bounded by ATR
Layer 6  Target                → next level or 2R, whichever comes first
Layer 7  Management            → breakeven, partial, trail, time exits
```

Then the risk manager (main `README.md`, section 11) decides quantity and gives final approval.

**Principle:** price levels decide *where* to trade, VWAP and EMAs decide *which direction*, volume decides *whether the move is real*, ATR decides *how much room* to give.

All rules run on **closed candles** only (5m for entries, 15m for bias, daily for levels).

---

## 2. Inputs and formulas

### 2.1 Levels (calculated before 09:15)

From the previous trading day's High (H), Low (L), Close (C):

| Level | Formula |
|---|---|
| PDH / PDL / PDC | Previous day high / low / close |
| Pivot (P) | `(H + L + C) / 3` |
| BC (bottom central) | `(H + L) / 2` |
| TC (top central) | `2 × P − BC` |
| CPR | Range between `min(TC, BC)` and `max(TC, BC)` |
| CPR width % | `abs(TC − BC) / P × 100` |
| R1 / S1 | `2P − L` / `2P − H` |
| R2 / S2 | `P + (H − L)` / `P − (H − L)` |
| Daily swing levels | Pivot highs/lows on daily chart (high higher than 2 days each side), last 60 days |

### 2.2 Opening range (09:15–09:30)

| Value | Definition |
|---|---|
| ORH | Highest high of the first three 5m candles (09:15, 09:20, 09:25) |
| ORL | Lowest low of the same candles |
| OR size | `ORH − ORL` |
| Gap % | `(today open − PDC) / PDC × 100` |

### 2.3 Indicators

| Indicator | Timeframe | Formula / note |
|---|---|---|
| VWAP | Session | `Σ(price × qty) / Σ(qty)` from 09:15 |
| EMA 9, EMA 20 | 5m and 15m | `ema = close × k + prev × (1 − k)`, `k = 2/(n+1)` |
| RSI 14 | 5m | Wilder's smoothing |
| Volume ratio | 5m | `candle volume / SMA20(volume)` of the **same time of day** if available, else last 20 candles |
| ATR 14 | 5m and daily | True range = `max(H − L, |H − prevC|, |L − prevC|)`, Wilder's smoothing |

### 2.4 Level list for a stock

```ts
levels = sortUnique([PDH, PDL, PDC, P, TC, BC, R1, R2, S1, S2, ...dailySwings, ORH, ORL])
nextResistance(price) = smallest level  > price + 0.1 × ATR5
nextSupport(price)    = largest  level  < price − 0.1 × ATR5
```

Levels closer than `0.25 × ATR5` to each other are merged into one zone (use the average).

---

## 3. Layer 0: Global gates

Checked once per candle, for the whole system. If any is true → **no new entries**.

| ID | Rule |
|---|---|
| G1 | Kill switch is on (daily loss limit, loss streak, manual) |
| G2 | Feed state is not `HEALTHY` |
| G3 | Time < 09:30 (opening range still forming) **except** ORB checks start at 09:30 close |
| G4 | Time ≥ 14:45 |
| G5 | 12:00–13:00 lunch window → only `VWAP_PULLBACK` allowed, no breakouts (low volume, false breaks) |
| G6 | Max trades for the day reached |
| G7 | Major scheduled event in the next 15 min (RBI policy, budget speech, index-heavy result) |
| G8 | Nifty moved more than ±1.5% in the last 15 minutes (shock candle) → pause 15 min |

```ts
function globalGate(now: Time, s: SystemState): { ok: boolean; reason?: string } {
  if (s.killSwitch)                return { ok: false, reason: "G1 kill switch" };
  if (s.feed !== "HEALTHY")        return { ok: false, reason: "G2 feed" };
  if (now < t("09:30"))            return { ok: false, reason: "G3 opening range" };
  if (now >= t("14:45"))           return { ok: false, reason: "G4 cut-off" };
  if (s.tradesToday >= cfg.maxTrades) return { ok: false, reason: "G6 max trades" };
  if (s.eventWithin(15))           return { ok: false, reason: "G7 event" };
  if (Math.abs(s.nifty15mChangePct) > 1.5) return { ok: false, reason: "G8 shock" };
  return { ok: true };
}
```

---

## 4. Layer 1: Market regime (Nifty)

Most stocks follow the index. Decide once per 15m candle which directions are allowed.

### 4.1 Regime

```ts
type Regime = "TREND_UP" | "TREND_DOWN" | "SIDEWAYS";

function niftyRegime(n: NiftyState): Regime {
  const above = n.close > n.vwap && n.ema9_15m > n.ema20_15m;
  const below = n.close < n.vwap && n.ema9_15m < n.ema20_15m;
  const moved = Math.abs(n.dayChangePct) >= 0.25;

  if (above && moved) return "TREND_UP";
  if (below && moved) return "TREND_DOWN";
  return "SIDEWAYS";
}
```

### 4.2 Allowed directions

```ts
switch (regime) {
  case "TREND_UP":   allowed = { long: true,  short: false };  break;
  case "TREND_DOWN": allowed = { long: false, short: true  };  break;
  case "SIDEWAYS":   allowed = { long: true,  short: true, onlySetups: ["VWAP_PULLBACK"],
                                 sizeMultiplier: 0.5 };       break;
}
```

Exception R1-X: a stock with **HIGH-impact news** (news score ≥ +0.5 or ≤ −0.5) may trade in its news direction even against the regime, at half size.

### 4.3 Observe-only market diagnostics

The `regime.updated` event also reports supplemental Nifty diagnostics. They are for logging and later analysis only: they do **not** change R1 direction permissions, setup eligibility, signal size, or the existing G7/G8 event and shock gates.

| Diagnostic | Classification |
|---|---|
| ADX(14) trend strength | `TRENDING` when ADX ≥ 25; otherwise `RANGING`. `UNKNOWN` while warming up. |
| EMA9 slope | Percent change in 15m EMA9 over the prior 3 closed 15m candles; reported as a value, not used to set direction. |
| Volatility | Current 15m ATR(14) as a percent of close, compared with the median of the previous 20 such values: `LOW` at ≤ 0.75×, `HIGH` at ≥ 1.5×, otherwise `NORMAL`. `UNKNOWN` until history is available. |

These are initial diagnostic thresholds, not validated trading rules. All thresholds are configurable in `src/config/rules.ts`; evaluate their usefulness with replay and out-of-sample results before considering any effect on entries or sizing.

### 4.4 Day type from CPR width (optional bias)

| CPR width % | Day type | Effect |
|---|---|---|
| < 0.25% (narrow) | Likely trending day | Prefer ORB and LEVEL_BREAKOUT |
| 0.25–0.75% | Normal | All setups |
| > 0.75% (wide) | Likely range day | Prefer VWAP_PULLBACK, skip ORB |

Apply to Nifty and to each stock; the stock's own CPR wins if they disagree.

---

## 5. Layer 2: Stock bias

Evaluated on each 15m close for each watchlist stock. Result: `LONG`, `SHORT` or `NONE`.

```ts
function stockBias(s: StockState): "LONG" | "SHORT" | "NONE" {
  // Daily context
  const dailyUp   = s.d.close > s.d.ema20 || s.price > s.PDH;
  const dailyDown = s.d.close < s.d.ema20 || s.price < s.PDL;

  // 15m trend
  const m15Up   = s.m15.ema9 > s.m15.ema20 && s.m15.close > s.vwap;
  const m15Down = s.m15.ema9 < s.m15.ema20 && s.m15.close < s.vwap;

  // Position vs CPR
  const aboveCpr = s.price > Math.max(s.TC, s.BC);
  const belowCpr = s.price < Math.min(s.TC, s.BC);

  if (dailyUp && m15Up && aboveCpr)     return "LONG";
  if (dailyDown && m15Down && belowCpr) return "SHORT";
  return "NONE";
}
```

Then intersect with Layer 1:

```ts
if (bias === "LONG"  && !allowed.long)  bias = "NONE";
if (bias === "SHORT" && !allowed.short) bias = "NONE";
```

`NONE` → skip this stock until the next 15m close.

---

## 6. Layer 3: Setups

Three setups, checked on every 5m close for stocks with a bias. Each has an exact **trigger** (when to place the entry order) and **entry price**. LONG rules are shown; SHORT is the exact mirror (swap high/low, above/below, `>`/`<`).

### 6.1 Setup A: Opening Range Breakout (ORB)

**When:** 09:30–10:30 only. Not on wide-CPR days. Not if `|gap %| > 2` (gap already did the move).

| ID | Condition (LONG) |
|---|---|
| A1 | Bias = LONG |
| A2 | OR size between `0.5 × ATRdaily × 0.25` and `1.2 × ATRdaily × 0.25` (not too tight, not too wide) |
| A3 | A 5m candle **closes above ORH** |
| A4 | That candle's volume ratio ≥ 1.5 |
| A5 | Close is above VWAP |
| A6 | Close is not more than `0.5 × ATR5` above ORH (not chasing) |

**Entry:** buy-stop (SL-M/SL limit) at `breakout candle high + 1 tick`, valid for the next 2 candles. If not triggered → cancel.

**Stop (structure):** `max(ORL, breakout candle low) − buffer` (see section 8).

```ts
function setupORB(s: StockState, c: Candle): SetupResult | null {
  if (now < t("09:30") || now > t("10:30")) return null;
  if (s.dayType === "RANGE" || Math.abs(s.gapPct) > 2) return null;
  const orOk = s.orSize >= 0.125 * s.atrDaily && s.orSize <= 0.3 * s.atrDaily;
  if (!orOk) return null;

  if (s.bias === "LONG" &&
      c.close > s.ORH && c.close > s.vwap &&
      c.volRatio >= 1.5 &&
      c.close - s.ORH <= 0.5 * s.atr5) {
    return { setup: "ORB", side: "BUY",
             entry: c.high + s.tick, structureStop: Math.max(s.ORL, c.low),
             validCandles: 2 };
  }
  // SHORT mirror ...
  return null;
}
```

### 6.2 Setup B: Level breakout (PDH / R1 / daily swing)

**When:** 09:45–14:30, not in the lunch window.

| ID | Condition (LONG) |
|---|---|
| B1 | Bias = LONG |
| B2 | Key level L = nearest of {PDH, R1, daily swing high} above price at the start of the candle |
| B3 | Price has tested L at least once today without closing above (level is "known") |
| B4 | A 5m candle **closes above L + 0.1 × ATR5** |
| B5 | Volume ratio ≥ 1.8 |
| B6 | Candle body ≥ 50% of its range (strong close, not a wick) |
| B7 | Close above VWAP and EMA9 > EMA20 on 5m |

**Entry, two options (choose one in config):**
- `BREAK`: buy-stop at breakout candle high + 1 tick.
- `RETEST` (default, fewer false breaks): limit buy at `L + 0.1 × ATR5` if price comes back within the next 3 candles and the retest candle closes above L. If price runs away without retest → skip.

**Stop:** `L − 0.5 × ATR5` (back below the level = breakout failed).

### 6.3 Setup C: VWAP / EMA pullback (trend continuation)

**When:** 09:45–14:30, allowed in lunch window and SIDEWAYS regime.

| ID | Condition (LONG) |
|---|---|
| C1 | Bias = LONG, and 5m EMA9 > EMA20 for at least the last 6 candles (established trend) |
| C2 | Price made a new intraday high in the last 12 candles (trend is alive) |
| C3 | Pullback: a candle's low touches the zone `[EMA20, max(VWAP, EMA9)]` (within `0.2 × ATR5`) |
| C4 | During the pullback, the pullback candles' average volume ratio < 1.0 (selling is weak) |
| C5 | No pullback candle closed below VWAP − `0.3 × ATR5` |
| C6 | **Trigger candle:** a green 5m candle closes above the previous candle's high, with volume ratio ≥ 1.2 |
| C7 | RSI14 between 40 and 65 at trigger (cooled down, not broken) |

**Entry:** buy-stop at trigger candle high + 1 tick, valid 1 candle.

**Stop:** `pullback low − buffer`.

```ts
function setupPullback(s: StockState, w: Candle[] /* last 12, oldest first */): SetupResult | null {
  const c = w[w.length - 1], prev = w[w.length - 2];
  if (s.bias !== "LONG") return null;                 // SHORT mirror omitted
  if (!w.slice(-6).every(x => x.ema9 > x.ema20)) return null;            // C1
  if (Math.max(...w.map(x => x.high)) < s.dayHighBefore(w[0])) return null; // C2

  // find pullback segment: candles after the last swing high
  const pb = candlesSinceSwingHigh(w);
  if (pb.length < 2) return null;
  const pbLow = Math.min(...pb.map(x => x.low));
  const zoneHi = Math.max(s.vwap, c.ema9) + 0.2 * s.atr5;
  const zoneLo = c.ema20 - 0.2 * s.atr5;
  if (pbLow > zoneHi || pbLow < zoneLo) return null;                     // C3
  if (avg(pb.map(x => x.volRatio)) >= 1.0) return null;                  // C4
  if (pb.some(x => x.close < s.vwap - 0.3 * s.atr5)) return null;        // C5

  const trigger = c.close > c.open && c.close > prev.high && c.volRatio >= 1.2; // C6
  if (!trigger || c.rsi14 < 40 || c.rsi14 > 65) return null;             // C7

  return { setup: "VWAP_PULLBACK", side: "BUY",
           entry: c.high + s.tick, structureStop: pbLow, validCandles: 1 };
}
```

### 6.4 Setups not used in v1

Counter-trend reversals, VWAP fades, gap fills and range scalps. They need different risk handling; add them only after v1 has data.

### 6.5 Practice mode (paper only)

Off by default. `PRACTICE_MODE=on` adds two simple entries so the paper system has trades to learn from. **They lose a little on past data and are not a strategy.** They run only when the rule set above gave no signal, and never in live mode (startup is refused).

| Entry | Condition |
|----|------|
| `PRACTICE_GAP` | Opened more than 1% from the previous close and, at 09:45, still beyond its open in the gap's direction |
| `PRACTICE_ORB` | First 15-minute close beyond the high or low of 09:15–09:45, up to 12:00 |

| Check | Rule |
|----|------|
| P1 | One of the two entries happened |
| P2 | No candle is missing since the open |
| P3 | Nifty is beyond both its previous close and today's open, in the trade's direction |
| P4 | The stop is at the structure (opposite side of the range, or the day's extreme so far), but never closer than the charges need; more than 1.5% away is skipped |
| P5 | News is not against the trade (same limit as F4) |
| P6 | No other open or waiting trade in the sector |

Gates G1–G8 and every risk-manager check apply unchanged; the lunch restriction does not matter because entries end at 12:00. One practice signal per stock per day (a restart forgets this). Exits: stop, half at 1R then breakeven, the rest at 2R, adverse news, kill switch and square-off. The VWAP exit (M5), time stop (M6) and trailing (M8, M9) are not used, because these wide stops need the day to play out.

---

## 7. Layer 4: Confirmation filters

Applied to any setup result. All must pass.

| ID | Rule (LONG; mirror for SHORT) | Reason |
|---|---|---|
| F1 | RSI14 (5m) < 72 at entry | Avoid buying an exhausted move |
| F2 | Room to target: the final T2 (0.1R before the next level, rounded to the price step) is ≥ 1.5 × risk away | No point buying right under a wall; the risk manager checks the same number |
| F3 | Distance from VWAP ≤ `2 × ATR5` | Too stretched from fair value |
| F4 | News gate: effective news score > −0.3 | Don't buy into bad news |
| F5 | Spread ≤ 0.1% and depth on ask side ≥ 3 × order qty | Fillable |
| F6 | No other position, pending order or waiting signal in the same sector | Avoid doubling one bet |
| F7 | Not within 2 candles after a stop-out on this stock | Cooldown |
| F8 | Previous candle is not a giant candle (range > 2.5 × ATR5) | Chasing a spike |

```ts
const filters: Filter[] = [rsiOk, roomOk, vwapStretchOk, newsOk, liquidityOk, sectorOk, cooldownOk, noSpikeOk];
const failed = filters.map(f => f(setup, s)).filter(r => !r.passed);
if (failed.length) { log("FILTER_REJECT", failed); return null; }
```

### 7.1 Trade plan checks (all off)

Four checks on a finished signal, each with its own switch in `config/rules.ts`. They can only skip a signal; they never change its entry, stop, targets or size, and the risk manager still checks everything after them. They apply to practice entries too. A skipped signal reads `trade plan failed: <IDs>`.

| ID | Switch | Rule |
|---|---|---|
| `DAY_RANK` | `dayRank.enabled` | The stock is in the first 10 of the watched stocks. Ranked at 09:45 and every 30 minutes, half on volume so far against the usual volume by that time, half on the usual daily move (daily ATR %) |
| `ROOM` | `room.enabled` | Room ahead ≥ 1.5 × the stop distance and ≥ the smallest target the risk limits allow (about 1.06% at current charges) |
| `COST_MULTIPLE` | `costFilter.enabled` | Gain at the final target ≥ 3 × the full round-trip cost: brokerage, STT, exchange and SEBI fees, stamp duty, GST and 0.15% slippage (`costFilter.minMultiple`) |
| `MIN_PROFIT` | `plannedProfit.enabled` | Planned profit after charges and 0.15% slippage ≥ ₹200 |

- **Volume only raises a rank.** Normal, low and unknown volume all count the same, so a steady stock that usually moves well can rank high on a normal-volume day.
- **Room ahead** is the nearer of the next real level (yesterday's high or low, daily swings; pivots are not counted) and what is left of the usual daily move, measured from today's opposite extreme. Example (SELL at 500, today's high 504, usual move 10): the usual move ends at 494, so at most 6 is left.
- **Planned profit** is half at T1 and half at T2, at the size the risk limits give, including half size on sideways days. A target beyond the room counts only up to the room, so a far target cannot pass the check.
- **Cost multiple** uses the real quantity and that day's charge rates. The cost is about 0.256% of the trade value, so 3 × needs a target about 0.77% away and 4 × about 1.02%. Example (SELL at 161.33, target 160.93, 309 shares): the target gains ₹123.60 and the round trip costs ₹127.71, so the target is 0.97 × the cost and the signal is rejected.
- If levels or charge rates are missing, `ROOM` and `MIN_PROFIT` skip the trade. Without charge rates `COST_MULTIPLE` does too.

---

## 8. Layer 5: Stop loss

The stop is placed where the trade idea is **proven wrong**, then bounded by ATR so it is neither inside normal noise nor too far.

### 8.1 Calculation

```ts
function stopLoss(side: Side, entry: number, structureStop: number, atr5: number, tick: number) {
  const buffer = Math.max(0.1 * atr5, 2 * tick);
  let stop = side === "BUY" ? structureStop - buffer : structureStop + buffer;
  let risk = Math.abs(entry - stop);

  const minRisk = 0.5 * atr5;   // tighter than this = noise will hit it
  const maxRisk = 1.5 * atr5;   // wider than this = setup too loose

  if (risk < minRisk) {         // widen to minimum
    stop = side === "BUY" ? entry - minRisk : entry + minRisk;
    risk = minRisk;
  }
  if (risk > maxRisk) return null;   // do NOT shrink a wide stop; skip the trade

  return { stop: roundToTick(stop, tick), risk };
}
```

### 8.2 Rules

| ID | Rule |
|---|---|
| S1 | Every entry has a stop before the order is sent |
| S2 | Stop = structure (setup low/high or broken level) − buffer |
| S3 | If risk < 0.5 × ATR5 → widen stop to 0.5 × ATR5 |
| S4 | If risk > 1.5 × ATR5 → **skip the trade** (never squeeze the stop to fit) |
| S5 | Risk also must be between 0.3% and 1.5% of price (risk-manager limits) |
| S6 | Stop is placed at the broker (SL-M) immediately after entry fill |
| S7 | Stop is only ever moved **in the trade's favour**, never away |

Quantity is not decided here; the risk manager sizes the position so that `risk × qty ≤ 1% of capital`.

### 8.3 Trades built for bigger moves (`biggerMoves`, off)

**The problem.** S4 and the risk manager's charges limit work against each other. An average 5-minute candle is about 0.23% of the price, so S4 allows a stop of about 0.34%. The charges limit (15% of the risk) needs about 0.71%. In a check of 37,027 candles, 98.6% could not give an approved trade, whatever the setup.

**The rule.** With `biggerMoves.enabled` on, this replaces S2–S4 and section 9 for every setup of the rule set, with or without scoring. Practice entries keep their own plan. `risk.ts` is unchanged and still decides.

- **15-minute candles find the setup.** The setups and filters read the last closed 15-minute candle and its indicators. Wherever they say ATR5, it is then the 15-minute ATR.
- **5-minute candles only time the entry.** A setup can be entered during the 15 minutes after its candle closed.

| ID | Rule |
|---|---|
| `BIG_ENTRY` | For a buy, a 5-minute candle closes above its open and above the 15-minute setup candle's close. The order is a stop order one tick above that 5-minute candle, valid for 3 candles |
| `BIG_STOP` | Stop 0.05% beyond the latest 15-minute swing of today (for a buy, a low with a higher low on both sides; today's low if there is none) and beyond the setup's own level. Moved out to 1.05 × the smallest stop the charges limit accepts if closer. Skipped if more than the risk limits' widest stop (1.5%) |
| `BIG_TARGET` | One target for the whole position, 0.1R before the first level that is at least 2R away: R1, R2, R3 for a buy, S1, S2, S3 for a sell. The pivot, the previous day's high and low and the daily swings count too. If the usual daily move ends sooner, the target is there. Skipped when that is under 2R |
| `BIG_COST` | The charges fit the limit for this exact stop and target |

R1, R2, S1, S2 are the pivots of section 2. The third pair uses the same previous day (P is the pivot):

```
R3 = high + 2 × (P − low)
S3 = low − 2 × (high − P)
```

All of them come from the previous day, so they do not change during the day.

Example: buy at 500. The latest 15-minute low is 497, only 0.6% away, so the stop moves out to about 496.25 (0.75%) and the target must be at least 507.50. R1 is 504, too close, so it is passed. R2 is 511, so the target is about 510.60, or 2.8 times the risk. If the usual daily move ended at 506, the trade would be skipped.

**Exits.** Only the stop, the target, bad news, the kill switch and 15:15 close such a trade. There is no half exit at 1R, and the VWAP exit (M5), time stop (M6) and trailing (M8, M9) are not used, because they are sized for tight stops. T1 and T2 hold the same price, which is how the app recognises these trades after a restart.

**It removes the clash, not the losses.** In a candle replay of 71 days (17 April to 2 November 2026, 30 stocks a day) with scoring on, approved signals went from 2 to 44. The 29 trades made a net loss of ₹475 (−0.16R on average). That replay did not know the sector of stocks outside the Nifty 100, so one open position blocked most others. With the sectors known: 51 approved, 34 trades, −₹2,934 (−0.32R).

### 8.4 Stop and target from the ATR (`atrPlan`, off)

ATR is the average size of the last 14 candles, so the plan adapts to how much the stock moves now. With `atrPlan.enabled` on, this replaces S2–S4 and section 9 for every setup of the rule set, with or without scoring.

| ID | Rule |
|---|---|
| `ATR_STOP` | The widest of 2 × the 5-minute ATR, 1.5 × the 15-minute ATR, the setup's own level, and 1.05 × the smallest stop the charges limit accepts (about 0.75%). Skipped above 1.5%, or before today's first 15-minute candle has closed |
| `ATR_TARGET` | One target for the whole position, 3 × the 15-minute ATR. Skipped when that is under 1.5 × the stop |
| `ATR_COST` | The charges fit the limit for this exact stop and target |

- **Why not the ATR alone.** A 5-minute ATR is about 0.23% of the price, so 2 × is about 0.45%. The charges limit in `risk.ts` needs about 0.71%, so every such trade would be rejected (the problem in 8.3). The stop is therefore moved out when the ATR gives less.
- **A quiet stock is skipped, not stretched.** Its target stays at 3 × the 15-minute ATR. If that is too near for the wider stop, there is no trade.
- **Exits** are the same as in 8.3: only the stop, the target, bad news, the kill switch and 15:15.
- **With `biggerMoves` on too**, setups and the entry follow 8.3 and the stop and target follow this section.

Example: buy at 500, 5-minute ATR 1.20, 15-minute ATR 3.00. The ATR distances are 2.40 and 4.50. The larger one counts and the charges need only about 3.75, so the stop is 495.50. The target is 509.00, which is 2 × the stop. With a 15-minute ATR of 1.80 the stop would be moved out to about 496.25 and the target would be 505.40, only 1.4 × the stop, so the trade is skipped.

**Replay result** (17 April to 2 November 2026, 71 days, 30 stocks a day, scoring on, net after charges):

| Run | Signals | Approved | Trades | Net | Average |
|---|---|---|---|---|---|
| scoring alone | 347 | 2 | 2 | −₹159 | −0.40R |
| + `costFilter` 3 × | 82 | 2 | 2 | −₹159 | −0.40R |
| + `costFilter` 4 × | 25 | 2 | 2 | −₹159 | −0.40R |
| + `dailyMovers` | 265 | 2 | 2 | −₹159 | −0.40R |
| + `atrPlan` | 774 | 315 | 202 | −₹10,331 | −0.21R |
| + `atrPlan`, `dailyMovers` | 603 | 277 | 174 | −₹4,570 | −0.14R |
| + all three | 588 | 277 | 174 | −₹4,570 | −0.14R |

`atrPlan` lets trades through and `dailyMovers` improves them, but both halves of the period still lose. Keep all three off for paper trading until a run is positive over many days.

### 8.5 Morning plan (`morningPlan`, off)

A list of 10 stocks with every price ready before the open, and only the first few that break their level are traded. With `morningPlan.enabled` on, it takes the place of all other setups and of practice mode.

**Before the open.** The scanner ranks its pool and picks the best 10 (`stocks`), with its usual sector and group limits. Each gets:

| Price | How it is set |
|---|---|
| Buy level | Yesterday's high |
| Sell level | Yesterday's low |
| Stop distance | The larger of 0.25 × the usual daily move (daily ATR) and 1.05 × the closest stop the charges limit accepts (about 0.75%). At most 1.5% |
| Target distance | 0.5 × the usual daily move, one target for the whole position. Under 1.5 × the stop the stock gets no plan |

**At 09:30.** If the first 15 minutes went beyond a level, the level moves to their high (or low), so an old break cannot trigger. The distances stay the same.

**Entry**, on 5-minute closes from 09:35 to 13:00:

| ID | Rule |
|---|---|
| `MP_LEVEL` | This candle closed beyond the level and the one before did not |
| `MP_CANDLE` | The candle closed in the trade's direction |
| `MP_VOLUME` | Volume ≥ 1.5 × usual for that time of day |
| `MP_NIFTY` | Nifty is on the same side of its previous close and of today's open |
| `MP_CHASE` | The close is at most half the stop distance past the level |
| `MP_NEWS` | No strong news against the trade |
| `MP_LIMIT` | A trade is still free: the first 3 (`maxTrades`) are taken. An entry that is waiting holds its place and gives it back if it is not filled |

- **First to trigger** follows the clock, one 5-minute candle after the other. When several stocks break in the same candle, the one with the strongest volume goes first.
- **One trade a stock a day**, at full size. The stop and target keep their planned distances from the actual entry.
- **Exits** as in 8.3: the stop, the target, bad news, the kill switch or 15:15.
- **`risk.ts` still decides.** With `maxOpenPositions: 2` a third trade has to wait until one of the first two is closed; a break that comes earlier is rejected.
- After a restart during the day the count of planned trades starts again; the risk manager's own daily limit does not.

Example: yesterday's high 505, close 500, usual daily move 20. The list says buy above 505, stop 500, target 515. At 09:45 a candle closes at 506 on twice the usual volume while Nifty is up: the order is a limit at 506.25, stop 501.25, target 516.25.

**Charges and order size.** Below about ₹66,667 an order, every charge is a percentage, so the size does not change the cost. Above it the brokerage stops at ₹20 an order:

| Order | Charges, round trip | Share of the order |
|---|---|---|
| ₹20,000 | ₹21 | 0.107% |
| ₹50,000 | ₹54 | 0.107% |
| ₹66,667 | ₹71 | 0.107% |
| ₹1,00,000 | ₹83 | 0.083% |
| ₹2,00,000 | ₹119 | 0.060% |

**Replay result** (17 April to 2 November 2026, 71 days, 10 picked from 30 stocks a day, net after charges):

| Run | Trades | Wins | Net | Average |
|---|---|---|---|---|
| `morningPlan` | 103 | 33% | −₹8,490 | −0.18R |
| `morningPlan` with 4 trades | 105 | 32% | −₹9,115 | −0.19R |
| `morningPlan` + `dailyMovers` | 108 | 39% | −₹2,676 | −0.07R |
| `morningPlan` + `costFilter` | 103 | 33% | −₹8,490 | −0.18R |

Both halves lose in every run. The replayed days have no pre-open prices, so the picks were ranked without today's gap.

### 8.6 Morning table: picks and reserves (`planRank`, off)

Needs `morningPlan`. It compares the 10 prepared stocks in one table, with the same money for each, and decides who may trade.

1. **Money.** `budget` (₹1,00,000) is split equally over `maxTrades` picks: ₹33,333 each, never more than `risk.ts` allows for one order. It only makes orders smaller.
2. **Planned profit** = target distance × quantity − charges − 0.15% slippage. Under `minProfit` (₹240), or when one share costs more than the share of the money, the stock is `REJECTED`.
3. **Order**, set by `by`:

| `by` | Best first |
|---|---|
| `PROFIT` | Biggest planned profit |
| `EXPECTED` | Best average result, after costs, of the same plan on the stock's own past breaks (up to 60 daily candles before today) |
| `SCANNER` | The scanner's order |

4. **The first 3 are `PICK`, the rest `RESERVE`.** A pick may trade on its first confirmed break. A reserve may trade only on its own fresh break from `reserveFrom` (11:00), and only when a trade is still free. An earlier break is passed over, not saved (`MP_RESERVE`).
5. **A pick that loses its plan** by 09:30 hands its place to the next stock: the table is made again with the opening range.
6. When several break in the same candle, the best place goes first.

Example: price ₹500, usual daily move 4%. The target is 2% (₹10) away, ₹33,333 buys 66 shares, so the target brings ₹660, about ₹86 of costs go off, and the planned profit is ₹574.

**Past breaks.** A day counts when it traded beyond the previous day's high or low. Daily candles don't show the order of prices, so a day that touched both the stop and the target counts as stopped, which makes the number cautious. With few breaks it is pulled towards the average of the whole list (`priorBreaks` 20). With under 25 daily candles a stock has no levels at all.

**How often targets were reached** (4,812 breaks of the previous day's high or low, 199 stocks, 98 days, April to November 2026):

| Target | Reached by 15:15 | Reached before the plan's stop |
|---|---|---|
| 0.5% | 67% | 60% |
| 1% | 44% | 38% |
| 1.5% | 29% | 25% |
| 2% | 19% | 16% |
| 3% | 8% | 7% |
| 4% | 4% | 3% |

**Replay result** (71 days, as in 8.5; orders are ₹33,333 here and ₹50,000 there, so compare the averages):

| Run | Trades | Wins | Net | Average | Average with `dailyMovers` |
|---|---|---|---|---|---|
| `morningPlan` alone | 103 | 33% | −₹8,490 | −0.18R | −0.07R |
| `SCANNER` | 76 | 25% | −₹8,984 | −0.41R | −0.21R |
| `PROFIT` | 73 | 25% | −₹8,454 | −0.40R | −0.21R |
| `EXPECTED` | 77 | 30% | −₹6,683 | −0.31R | −0.29R |

No ranking beat the scanner's order in both halves with and without `dailyMovers`, and every table did worse than taking the first three to break.

---

## 9. Layer 6: Targets

```ts
function targets(side: Side, entry: number, risk: number, levels: number[]) {
  const dir = side === "BUY" ? 1 : -1;
  const t1 = entry + dir * 1.0 * risk;                         // partial exit
  const rTarget = entry + dir * 2.0 * risk;
  const lvl = side === "BUY" ? nextResistance(entry, levels) : nextSupport(entry, levels);

  // Final target = whichever comes first: the next level (slightly before it) or 2R
  const beforeLevel = lvl !== undefined ? lvl - dir * 0.1 * risk : undefined;
  let t2 = rTarget;
  if (beforeLevel !== undefined && dir * (beforeLevel - entry) < dir * (rTarget - entry)) t2 = beforeLevel;

  return { t1, t2: roundToTick(t2) };
}
```

| ID | Rule |
|---|---|
| T1 | First target T1 = entry + 1R: exit **50%** of quantity |
| T2 | Final target T2 = min(2R, just before next resistance) for longs |
| T3 | If T2 < 1.5R (level too close) → trade should already have failed filter F2 |
| T4 | On strong trend days (narrow CPR, regime in trade direction), T2 may be replaced by trailing (section 10) instead of a fixed exit |

---

## 10. Layer 7: Trade management and exits

Runs on every tick for open positions (price checks) and every 5m close (candle checks). Exits are checked in this **priority order**; the first one that fires wins.

```ts
function manage(p: Position, tick: NormalizedTick, closed?: Candle): Action {
  // 1. Hard exits (always first)
  if (p.hitStop(tick.price))                 return exitAll("STOP");      // broker SL usually fills first
  if (now() >= t("15:15"))                   return exitAll("SQUARE_OFF");
  if (system.killSwitch)                     return exitAll("KILL_SWITCH");

  // 2. Targets
  if (!p.t1Done && p.reached(p.t1, tick))    return exitPartial(0.5, "T1");   // then move stop to breakeven
  if (p.t2 && p.reached(p.t2, tick))         return exitAll("TARGET");

  // 3. Candle-based exits (only on 5m close)
  if (closed) {
    if (p.side === "BUY"  && closed.close < s.vwap - 0.2 * s.atr5) return exitAll("VWAP_LOST");
    if (p.side === "SELL" && closed.close > s.vwap + 0.2 * s.atr5) return exitAll("VWAP_LOST");
    if (p.candlesOpen >= 12 && p.currentR < 0.5)                   return exitAll("TIME_STOP");
    if (newsAgainst(p, -0.5))                                       return exitAll("NEWS");
    if (p.t1Done) return trail(p, closed);                          // move stop up
  }
  return HOLD;
}
```

### 10.1 Rules

| ID | Rule |
|---|---|
| M1 | **Stop hit** → exit all (broker SL-M handles this) |
| M2 | **15:15** → square off everything |
| M3 | **T1 (1R) reached** → sell 50%, move stop on the rest to entry + its actual charges + slippage (0.05%), at most half way to T1 |
| M4 | **T2 reached** → exit rest |
| M5 | **VWAP lost**: 5m close beyond VWAP by more than 0.2 × ATR5 against the trade → exit all (thesis broken) |
| M6 | **Time stop**: after 12 candles (1 hour) if trade is below +0.5R → exit (no momentum) |
| M7 | **Adverse news**: HIGH-impact news against the position → exit all |
| M8 | **Trailing** (after T1): stop = max(current stop, low of last 2 closed 5m candles − buffer, EMA9 − 0.2 × ATR5) for longs |
| M9 | **Stall at level**: price reaches within 0.1 × ATR5 of a major level and the next candle closes back → tighten stop to that candle's low |
| M10 | Never add to a losing position; never widen a stop |

### 10.2 Optional management rules (off)

Two switches, tested one at a time in replay. Both read the volume ratio the entry rules use.

**`nextLevel`: follow the price from level to level.** Works on trades with one target, so it needs `biggerMoves`.

- When a 5-minute candle closes beyond a level (R1, R2, R3 or another level of section 8.3) with volume of at least 1.2 × usual, the stop moves to 0.2% behind that level.
- When the price reaches the target, the trade is not closed at once. The stop moves to 0.25% behind the target and the 5-minute close decides. If it closes beyond the target's level with that volume, the target becomes 0.1% before the next level at least 0.4% away. Otherwise the profit is taken.

Example: buy at 1,000 with the target just before R2 at 1,035. R1 at 1,018 breaks on strong volume, so the stop goes to about 1,016. If R2 breaks the same way, the target becomes R3.

**`volumeExit`: leave when volume turns against the trade.** For a buy, close the trade (reason `VOLUME`) when a 5-minute candle falls with volume of at least 1.8 × usual, a body of at least half its range, and a close below the previous candle's low. It applies to every trade except practice trades.

Replay result (17 April to 2 November 2026, 71 days, scoring and `biggerMoves` on; made before the replay knew the sectors of stocks outside the Nifty 100, so compare the rows only with each other):

| Run | Trades | Net | Average |
|---|---|---|---|
| `biggerMoves` alone | 29 | −₹475 | −0.16R |
| plus `nextLevel` | 32 | −₹2,053 | −0.28R |
| plus `volumeExit` | 31 | −₹924 | −0.22R |
| plus both | 32 | −₹2,240 | −0.30R |

### 10.3 Management as a state machine

```
ENTRY_PENDING ──fill──► OPEN_FULL ──T1──► OPEN_HALF_BE ──T2/trail/exit──► CLOSED
      │                     │                   │
      └─expire─► CANCELLED  └─stop/VWAP/time─►  └─trail stop/VWAP─► CLOSED
```

```ts
switch (p.state) {
  case "ENTRY_PENDING": if (filled) p.state = "OPEN_FULL";
                        else if (expired) p.state = "CANCELLED"; break;
  case "OPEN_FULL":     /* M1, M2, M5, M6, M7; on T1 → OPEN_HALF_BE */ break;
  case "OPEN_HALF_BE":  /* M1 (at breakeven), M2, M4, M5, M7, M8, M9 */ break;
  case "CLOSED":
  case "CANCELLED":     cooldown(p.symbol); break;
}
```

---

### 10.3 Risk-manager cost check

| ID | Rule |
|---|---|
| `COST_TO_RISK` | Estimate round-trip charges for the sized quantity using the larger of T2 and stop exit values; reject if charges divided by initial risk exceed `maxCostToRiskR`. Rates use the IST decision date. |

This estimate assumes one exit order and excludes slippage and additional charges
from partial exits. `MIN_REWARD_RISK` still gates on T2; its detail also reports
the configured T1/T2 blended reward in R. Missing rates reject the trade.

## 11. Conflict resolution and priorities

| Situation | Rule |
|---|---|
| Two setups fire on the same candle for the same stock | Priority: `LEVEL_BREAKOUT` > `ORB` > `VWAP_PULLBACK`; take one only |
| Signals on several stocks on the same candle | Rank by `score = volRatio × roomToTargetR × (1 + |newsScore|)`; take the best that the risk manager approves |
| Daily bias and 15m bias disagree | `NONE` (no trade) |
| Stock bias opposite to Nifty regime | `NONE`, unless the HIGH-impact news exception applies (R1-X) |
| Indicator says go, but price is right under a level | Level wins: skip (filter F2) |
| Exit rules conflict (e.g. trail vs VWAP exit) | First in priority order of section 10 wins; exits are always taken, never delayed |
| Any doubt / missing data | No trade |

---

## 12. Full decision flow

```ts
// Runs on every 5m candle close
for (const stock of watchlist) {
  const g = globalGate(now, system);
  if (!g.ok) { log(stock, g.reason); continue; }

  if (positions.has(stock.symbol)) continue;            // one position per stock
  if (stock.state !== "IDLE") continue;                 // cooldown etc.

  const regime = niftyRegime(nifty);                    // updated on 15m close
  const allowed = allowedDirections(regime, stock.news);
  let bias = stockBias(stock);
  bias = intersect(bias, allowed);
  if (bias === "NONE") continue;

  const candidates = [setupLevelBreakout, setupORB, setupPullback]
    .filter(fn => setupAllowed(fn, regime, stock.dayType, now))
    .map(fn => fn(stock, lastCandles(stock, 12)))
    .filter(Boolean) as SetupResult[];
  if (!candidates.length) continue;

  const setup = candidates[0];                          // already in priority order

  const sl = stopLoss(setup.side, setup.entry, setup.structureStop, stock.atr5, stock.tick);
  if (!sl) { log(stock, "S4 stop too wide"); continue; }

  const tg = targets(setup.side, setup.entry, sl.risk, stock.levels);

  const f = runFilters(setup, sl, tg, stock);
  if (!f.ok) { log(stock, f.failed); continue; }

  const signal = buildSignal(stock, setup, sl, tg, allowed.sizeMultiplier ?? 1);
  bus.emit("signal.created", signal);                   // → risk manager → execution
}
```

```
                     ┌───────────────┐
 5m candle close ──► │ Global gates  │── fail ──► skip
                     └──────┬────────┘
                            ▼
                     ┌───────────────┐
                     │ Nifty regime  │──► allowed directions
                     └──────┬────────┘
                            ▼
                     ┌───────────────┐
                     │ Stock bias    │── NONE ──► skip
                     └──────┬────────┘
                            ▼
                     ┌───────────────┐
                     │ Setups A/B/C  │── none ──► skip
                     └──────┬────────┘
                            ▼
                     ┌───────────────┐
                     │ Stop (ATR)    │── too wide ──► skip
                     └──────┬────────┘
                            ▼
                     ┌───────────────┐
                     │ Targets       │
                     └──────┬────────┘
                            ▼
                     ┌───────────────┐
                     │ Filters F1–F8 │── fail ──► skip
                     └──────┬────────┘
                            ▼
                     Signal → Risk manager → Order
```

---

## 13. Worked examples

Numbers are illustrative.

### Example 1: VWAP pullback long

- Nifty: above VWAP, 15m EMA9 > EMA20, +0.4% → `TREND_UP`, longs allowed.
- Stock: daily close > daily EMA20, 15m trend up, price above CPR → bias `LONG`.
- 5m ATR = ₹3.00. VWAP ₹498.20, EMA9 ₹499.10, EMA20 ₹497.90.
- Pullback low ₹498.00 (inside the zone), pullback volume ratio 0.7.
- Trigger candle: green, closes ₹500.40 above previous high, volume ratio 1.4, RSI 56. High ₹500.60.

| Step | Value |
|---|---|
| Entry (buy-stop) | 500.60 + 0.05 = **₹500.65** |
| Buffer | max(0.1 × 3, 0.10) = ₹0.30 |
| Structure stop | 498.00 − 0.30 = **₹497.70** |
| Risk | ₹2.95 (between 0.5 × ATR = 1.50 and 1.5 × ATR = 4.50 ✓) |
| T1 (1R) | ₹503.60: sell 50%, stop → ₹500.65 |
| 2R | ₹506.55 |
| Next resistance (PDH) | ₹505.80 → T2 = 505.80 − 0.30 = **₹505.50** (1.64R) |
| Room check F2 | 505.80 − 500.65 = 5.15; T2 = 505.50 is 4.85 away ≥ 1.5 × 2.95 = 4.43 ✓ |

### Example 2: ORB skipped

- OR: ORH ₹1,210, ORL ₹1,182 → OR size ₹28. Daily ATR ₹40 → allowed OR size ₹5–12.
- OR size 28 > 12 → **A2 fails**, no ORB (the range is too wide; a stop at ORL would be too far).

### Example 3: Stop too wide

- Level breakout at ₹820, level L = ₹818, 5m ATR = ₹1.60 → structure stop = 818 − 0.80 = 817.20, risk = ₹2.80.
- Max risk = 1.5 × 1.60 = ₹2.40 → **S4: skip**. (Do not tighten the stop to make it fit.)

---

## 14. Parameters

```ts
// src/config/rules.ts
export const rules = {
  version: "v1",
  time: { orbStart: "09:30", orbEnd: "10:30", entryStart: "09:45", lunch: ["12:00", "13:00"],
          cutoff: "14:45", squareOff: "15:15" },
  regime: { minNiftyMovePct: 0.25, shockPct15m: 1.5, sidewaysSizeMult: 0.5,
            adxTrendMin: 25, emaSlopeLookback15m: 3, volatilityLookback15m: 20,
            lowVolatilityRatio: 0.75, highVolatilityRatio: 1.5 },
  cpr: { narrowPct: 0.25, widePct: 0.75 },
  orb: { maxGapPct: 2, minOrAtrFrac: 0.125, maxOrAtrFrac: 0.3, maxChaseAtr: 0.5, minVolRatio: 1.5 },
  breakout: { closeBeyondAtr: 0.1, minVolRatio: 1.8, minBodyPct: 0.5, mode: "RETEST", retestCandles: 3,
              stopAtr: 0.5 },
  pullback: { trendCandles: 6, lookback: 12, zoneAtr: 0.2, maxPbVolRatio: 1.0, maxBelowVwapAtr: 0.3,
              triggerVolRatio: 1.2, rsiMin: 40, rsiMax: 65 },
  filters: { rsiMax: 72, rsiMinShort: 28, minRoomR: 1.5, maxVwapDistAtr: 2, newsBlock: 0.3,
             maxSpreadPct: 0.1, depthMult: 3, cooldownCandles: 2, spikeAtr: 2.5 },
  dayRank: { enabled: false, top: 10, from: "09:45", everyMinutes: 30, volumeWeight: 0.5,
             dailyMoveWeight: 0.5 },
  room: { enabled: false, minStopMultiple: 1.5, levelReachedPct: 0.1 },
  plannedProfit: { enabled: false, minRupees: 200, slippagePct: 0.15 },
  stop: { bufferAtr: 0.1, bufferTicks: 2, minRiskAtr: 0.5, maxRiskAtr: 1.5 },
  biggerMoves: { enabled: false, entryValidCandles: 3, minTargetR: 2, bufferPct: 0.05, minStopMargin: 1.05 },
  costFilter: { enabled: false, minMultiple: 3, slippagePct: 0.15 },
  atrPlan: { enabled: false, stopAtr5: 2, stopAtr15: 1.5, targetAtr15: 3, minTargetR: 1.5, minStopMargin: 1.05 },
  dailyMovers: { enabled: false, days: 10, minDays: 8, minRangePct: 1.5, minTurnoverCrore: 100 },
  morningPlan: { enabled: false, stocks: 10, maxTrades: 3, rangeMinutes: 15, until: "13:00", stopAtrDaily: 0.25,
                 targetAtrDaily: 0.5, minStopMargin: 1.05, minVolRatio: 1.5, maxChaseR: 0.5, entryOffsetPct: 0.0005 },
  planRank: { enabled: false, by: "PROFIT", budget: 100000, minProfit: 240, slippagePct: 0.15, reserveFrom: "11:00", priorBreaks: 20 },
  nextLevel: { enabled: false, minVolRatio: 1.2, stopBehindPct: 0.2, lockPct: 0.25, beforeLevelPct: 0.1, minNextPct: 0.4 },
  volumeExit: { enabled: false, minVolRatio: 1.8, minBodyPct: 0.5 },
  targets: { t1R: 1, t1ExitFrac: 0.5, t2R: 2, levelOffsetR: 0.1 },
  manage: { vwapExitAtr: 0.2, timeStopCandles: 12, timeStopMinR: 0.5, trailCandles: 2, trailEmaAtr: 0.2,
            newsExitScore: 0.5 },
  atr: { period: 14 }, adx: { period: 14 },
  ema: { fast: 9, slow: 20 },
  rsi: { period: 14 },
  volume: { smaPeriod: 20 },
};
```

Penalty scoring (`scoring`, recorded but not deciding by default) is described in the [user manual](user-manual.md#penalty-scoring).

Every signal stores `rules.version` so results of different versions can be compared in the dashboard.

---

## 15. Testing the rules

1. **Unit tests** for every rule ID (A1–A6, B1–B7, C1–C7, F1–F8, S1–S7, M1–M10) with hand-made candles: one case that passes, one that fails, one edge case.
2. **Replay** recorded tick days and check that signals match what you would mark by hand on the chart.
3. **Backtest** each setup separately first (A only, B only, C only), then combined. Look at expectancy in R after costs per setup, per time bucket and per regime.
4. **Ablation**: switch one filter off at a time and compare. Keep only filters that improve expectancy out-of-sample.
5. **Paper trade** several weeks with the exact live code.
6. Tune on one period, verify on a different period. If a change only helps on the period it was tuned on, drop it.
