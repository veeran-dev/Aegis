# Aegis Code Review: Issues and Fix Prompts

Review of `veeran-dev/aegis` at commit `7b60890` (Initial Commit, 2026-12-21).

Each issue below has: what is wrong, why it matters, where it is, and a **ready-to-paste prompt** for a coding agent (Copilot / Claude). The prompts follow the repo's own `AGENTS.md` rules and the task template from `docs/modules.md`.

Suggested place in the repo: `docs/review-2026-12-21.md`.

---

## Summary

### What is already good

| Area | Result |
|---|---|
| Backend type-check, lint | Clean |
| Backend tests | **725 / 725 pass** (62 suites) |
| Frontend type-check, lint, tests | Clean, 6 / 6 pass |
| Secrets | None committed; `.env` git-ignored; single commit, no history leak |
| Live safety | Paper-only (`KiteBroker` does not exist yet); live needs `CONFIRM_LIVE=yes` |
| Order path | Only via `OrderGateway`: rate-limited, idempotent, retried protective stop |
| Config vs rule set | `config/rules.ts` matches `docs/rules.md` §14 exactly; `risk.ts` matches the risk table |

### Issues

| # | Issue | Severity | Blocks | Who |
|---|---|---|---|---|
| 1 | Tick size hard-coded to 0.05 (wrong above ₹1,000) | **High** | Live; paper realism | Agent |
| 2 | Order tags ~42 chars; Kite allows 20 | **High** | Live | Agent |
| 3 | `market_protection` not modelled for MARKET / SL-M | **High** | Live | Agent |
| 4 | Position-value cap always binds; costs eat 0.09–0.35R per trade | **High** (edge) | Profitability | **Human decision** + Agent |
| 5 | `sectors`, `events`, `asmGsm` empty → F6, G7, ASM_GSM inactive | Medium | Rule coverage | Agent + Human data |
| 6 | News model id `claude-haiku-4-5` is outdated | Medium | News quality | Agent |
| 7 | Dead config keys `rules.filters.maxSpreadPct`, `depthMult` | Low | Confusion | Agent |
| 8 | `capital: 200_000` still the README placeholder | Low | Sizing accuracy | **Human** |
| 9 | Nifty "VWAP" is a time-weighted average but named `vwap` | Low | Clarity | Agent |

### Recommended order

1 → 5 → 4 (decide) → 7 → 9 → 6 → 8, then build `KiteBroker` with 2 and 3 included.

---

## How to use the prompts

1. Open the repo in VS Code with Copilot (or Claude Code) in agent mode.
2. Paste **one prompt at a time**. Do not combine issues in one task.
3. Review the diff. Run `npm run check` in `apps/backend`.
4. Commit with the issue number in the message, e.g. `fix(#1): load tick size from instrument master`.

Every prompt starts with the same preamble. It is included in each prompt so you can paste them independently.

---

## Issue 1: Tick size hard-coded to 0.05

### Problem

`apps/backend/src/config/instruments.ts` sets `defaultTickSize: 0.05` for every symbol. `ConfigTickSizes` (`src/signal-engine/staticInputs.ts`) returns it unless a manual override exists, and the override map is empty.

Since April 2025 NSE sets tick size by price band and reviews it monthly:

| Price (₹) | Tick size (₹) |
|---|---|
| < 250 | 0.01 |
| 250 – 1,000 | 0.05 |
| > 1,000 – 5,000 | 0.10 |
| > 5,000 – 10,000 | 0.50 |
| > 10,000 – 20,000 | 1.00 |
| > 20,000 | 5.00 |

### Why it matters

- TCS, RELIANCE, INFY, LT, M&M, SUNPHARMA, BHARTIARTL and others trade above ₹1,000. Entries, stops and targets are rounded to ₹0.05, e.g. `3412.65`, which is **not a valid price** at a ₹0.10 tick. Kite will reject the order.
- Three broker rejections trip the kill switch (`maxBrokerRejections: 3`).
- `PaperBroker` accepts any price, so paper mode hides the bug.
- Below ₹250, 0.05 is valid but coarser than needed (worse stops and fills).

### Fix

- Load `tick_size` per instrument from Kite's instrument master (`getInstruments("NSE")`) each morning, cached for the day.
- Fallback: a pure function implementing the NSE price-band table, using the previous close, if the instrument master is unavailable.
- `PaperBroker` must reject prices that are not a multiple of the tick size, so paper mode catches this class of bug.

### Prompt

```text
Read AGENTS.md, docs/modules.md and docs/rules.md first. Follow every project and safety rule.
Run `npm run check` in apps/backend before finishing. Summarise what changed, contracts touched, tests added.

Task: Replace the hard-coded tick size with per-instrument tick sizes from the Kite instrument master.
Module: market-data (provider) + signal-engine (consumer wiring) + execution (PaperBroker validation)

Context:
- config/instruments.ts has defaultTickSize: 0.05; signal-engine/staticInputs.ts ConfigTickSizes returns it.
- NSE tick size is price-banded and reviewed monthly: <250 → 0.01; 250–1000 → 0.05; >1000–5000 → 0.10;
  >5000–10000 → 0.50; >10000–20000 → 1.00; >20000 → 5.00.

Do:
1. Add `src/market-data/instrumentMaster.ts`:
   - Port interface `InstrumentSource { listInstruments(exchange: "NSE"): Promise<InstrumentRow[]> }`
     with a Kite implementation using the existing kiteconnect client (getInstruments).
   - `InstrumentMaster` loads once per trading day (pre-market, from the orchestrator day schedule),
     keeps a map symbol → { instrumentToken, tickSize, lotSize }, and exposes `tickSize(symbol)`.
2. Add a pure function `nseTickSizeForPrice(price: number): number` in `src/shared/tickSize.ts`
   implementing the table above (boundaries: 250 and 1000 inclusive in the 0.05 band, >1000 is 0.10, etc.).
3. Implement `TickSizeProvider` as: instrument master value → else `nseTickSizeForPrice(prevClose)`
   → else config `tickSizes` override → never silently 0.05 for a symbol priced above 1000.
   Log a warning (AppLogger) when falling back.
4. Wire it in orchestrator/tradingSystem.ts in place of ConfigTickSizes. Keep ConfigTickSizes for tests only
   or delete it if unused.
5. PaperBroker.placeOrder: reject (status REJECTED, reason "TICK_SIZE") any price or trigger price that is
   not an integer multiple of the symbol's tick size (use integer paise maths, not floating modulo).
6. Keep `roundToTick` but make sure it is always called with the provider's tick size.

Tests:
- nseTickSizeForPrice: every band and each boundary (249.99, 250, 1000, 1000.05, 5000, 5000.5, 10000, 20000, 20001).
- InstrumentMaster with a fake InstrumentSource; fallback path when the source throws.
- PaperBroker rejects 3412.65 at tick 0.10 and accepts 3412.60.
- Signal engine scenario: a ₹3,400 stock produces entry/stop/targets that are multiples of 0.10.

Out of scope: KiteBroker, risk.ts, rule thresholds.
```

---

## Issue 2: Order tags too long for Kite

### Problem

`src/execution/executor.ts`:

```ts
const entryTag = (signalId: string) => `${signalId}:ENTRY`;
const stopTag  = (signalId: string) => `${signalId}:STOP`;
const exitTag  = (signalId: string, reason: ExitReason) => ...
```

With a UUID `signalId`, tags are ~42 characters. Kite's `tag` field allows **max 20 characters**, and longer tags make Kite **reject the order** (not truncate). Zerodha also recommends alphanumeric only.

`parseTag()` and idempotency (`ensureOrder` finds existing orders by tag) depend on this format, so the fix must keep idempotency.

### Why it matters

Every live order would be rejected → kill switch after 3. Paper mode does not enforce the limit.

### Fix

- Short, deterministic, alphanumeric tag: e.g. 12-char base36 short id derived from the signal id + 1-char kind (`E` entry, `S` stop, `T` target, `X` exit) + optional 1-char reason code. ≤ 20 chars.
- Persist the mapping `tag → signalId, kind` so reconciliation can resolve it (the short id should be stored on the signal/order row).
- `PaperBroker` enforces the same validation.

### Prompt

```text
Read AGENTS.md, docs/modules.md and docs/rules.md first. Follow every project and safety rule.
Run `npm run check` in apps/backend before finishing. Summarise what changed, contracts touched, tests added.

Task: Make broker order tags Kite-compatible (alphanumeric, max 20 characters) without breaking idempotency.
Module: execution (+ types/migration if a column is needed)

Context:
- src/execution/executor.ts builds tags as `${signalId}:ENTRY|STOP|...` (~42 chars with a UUID).
- Kite rejects orders whose tag exceeds 20 characters; use only [A-Za-z0-9].
- OrderGateway.ensureOrder relies on tags for idempotency; parseTag() is used in reconcile/sync.

Do:
1. Add `src/execution/orderTag.ts` with pure functions:
   - `shortId(signalId: string): string` → deterministic 12-char base36 (e.g. from a SHA-256 of the signalId).
   - `buildTag(shortId, kind: "E"|"S"|"T"|"X", reasonCode?: string)` → `A` + shortId + kind + reasonCode,
     always matching /^[A-Za-z0-9]{1,20}$/ (throw if not).
   - `parseTag(tag)` → { shortId, kind, reasonCode } | undefined.
   - A fixed map ExitReason ↔ 1-char reason code.
2. Store shortId with the signal (add a column via a new migration in apps/backend/migrations, e.g.
   008_signal_short_id.sql) and keep an in-memory map shortId → signalId in the executor, rebuilt from the DB
   on start-up, so reconcile can resolve broker orders back to signals.
3. Replace entryTag/stopTag/exitTag and the old parseTag in executor.ts with the new functions.
4. Add tag validation to the Broker contract: PaperBroker.placeOrder rejects tags that fail the regex
   (status REJECTED, reason "TAG_INVALID"), mirroring Kite.
5. Handle collisions defensively: if two live signals map to the same shortId, log an error and reject the
   second signal's order (never place an untagged or wrongly tagged order).

Tests:
- buildTag/parseTag round trip for every kind and reason code; length ≤ 20; regex holds.
- shortId deterministic for the same signalId; different for 10,000 random UUIDs (no collisions in test).
- Executor idempotency still holds: retrying ensureOrder with the same signal does not duplicate orders.
- Reconcile resolves a broker order with a short tag back to its signal after a simulated restart.
- PaperBroker rejects a 21-char tag and a tag containing ':'.

Out of scope: KiteBroker implementation, risk manager, signal engine.
```

---

## Issue 3: `market_protection` for MARKET and SL-M orders

### Problem

The protective stop is **SL-M**, and square-off / some exits are **MARKET**. Kite now requires a `market_protection` value on market-type orders; an explicit `0` is rejected, and `-1` means automatic protection. The `OrderRequest` type has no such field, so a future `KiteBroker` would place stops that Kite may reject.

### Why it matters

A rejected protective stop means a position without broker-side protection (the executor then closes at market, which may also be rejected). This is the most dangerous failure path in the system.

### Fix

- Add `marketProtection` to `OrderRequest` for `MARKET` and `SL-M`, driven by config (`-1` = auto, or a positive %).
- Validate at the contract level so no market-type order can be built without it.
- `PaperBroker` rejects MARKET / SL-M orders missing it (mirrors Kite), and simulates the protection band (fill no worse than trigger ± protection %).

### Prompt

```text
Read AGENTS.md, docs/modules.md and docs/rules.md first. Follow every project and safety rule.
Run `npm run check` in apps/backend before finishing. Summarise what changed, contracts touched, tests added.

Task: Model Kite's market protection on MARKET and SL-M orders so the future KiteBroker cannot send
unprotected market-type orders.
Module: execution (+ config/execution.ts)

Context:
- Protective stops are SL-M; square-off and some exits are MARKET (see src/execution/executor.ts).
- Kite requires market protection on market-type orders: 0 is rejected; -1 = automatic; positive = percent.
- OrderRequest lives in src/execution/broker.ts.

Do:
1. Add `marketProtection?: number` to OrderRequest. Make it REQUIRED at the type level for
   orderType "MARKET" | "SL-M" (discriminated union), absent for LIMIT / SL.
2. Add to config/execution.ts: `marketProtection: { mode: "AUTO" } | { mode: "PERCENT", value: number }`,
   default AUTO (maps to -1). Validate PERCENT value in (0, 10].
3. Set it in every place executor.ts builds a MARKET or SL-M request (stops, breakeven modify, exits,
   square-off, kill-switch flatten). A modify of an SL-M stop must keep the field.
4. PaperBroker: reject MARKET / SL-M without marketProtection or with 0 (reason "MARKET_PROTECTION").
   When filling, cap adverse slippage at the protection band; if the band is exceeded, leave the order
   OPEN (not filled) to mimic a protected market order that cannot fill, and emit order.updated.
5. Executor: if a protective SL-M cannot fill within the band and price is beyond the stop, raise a
   system.alert at error level and follow the existing "close at market" escalation.

Tests:
- Type-level: building an SL-M request without marketProtection fails to compile (use // @ts-expect-error).
- PaperBroker rejects 0 / missing; fills within band; stays OPEN when the band is exceeded.
- Executor sets the field on stop placement, breakeven modify, exit, square-off and kill-switch flatten.

Out of scope: KiteBroker implementation (it will read this field), risk.ts.
```

---

## Issue 4: Sizing cap always binds; costs consume a large part of R

### Problem

`positionSize()` (`src/risk-manager/sizer.ts`) takes the minimum of three caps. With the current `risk.ts` (capital ₹2,00,000, `riskPerTradePct 0.01`, `maxPositionValuePct 0.25`), the **value cap (₹50,000) always binds**. Calculated with the repo's own `positionSize` and `computeCosts`:

| Price | Stop distance | Qty (byRisk / byValue) | Real risk | % of capital | Round-trip costs | Costs / R |
|---|---|---|---|---|---|---|
| ₹300 | 0.3% | 2222 / **166** | ₹149 | 0.07% | ₹52.8 | **0.35R** |
| ₹300 | 0.6% | 1111 / **166** | ₹299 | 0.15% | ₹52.8 | 0.18R |
| ₹1,500 | 0.3% | 444 / **33** | ₹149 | 0.07% | ₹52.5 | **0.35R** |
| ₹1,500 | 1.2% | 111 / **33** | ₹594 | 0.30% | ₹52.5 | 0.09R |
| ₹3,000 | 0.3% | 222 / **16** | ₹144 | 0.07% | ₹50.9 | **0.35R** |
| ₹3,000 | 0.6% | 111 / **16** | ₹288 | 0.14% | ₹50.9 | 0.18R |

Also: `MIN_REWARD_RISK` checks `(t2 − entry) / risk ≥ 1.5`, but the rule set exits 50% at T1 (1R) and moves the stop to breakeven. A full winner averages about **1.25–1.5R**, not T2's ratio.

### Why it matters

- `riskPerTradePct: 0.01` is never reached; actual risk is 0.07–0.30%.
- Tight-stop trades start ~0.35R behind before the market moves. With ~1.25–1.5R average winners, the break-even win rate after costs is high.
- Analytics will report R based on the real risk, so expectancy will look worse than the rule set implies.

### Human decision first (`risk.ts` is human-edited only)

Choose one or combine:

| Option | Change | Effect | Risk |
|---|---|---|---|
| A. Cost filter (recommended now) | Add `maxCostToRiskR: 0.15` to `risk.ts` | Rejects trades whose round-trip costs exceed 0.15R | Fewer trades; safest |
| B. Raise min stop | `minStopDistancePct` 0.003 → 0.005 | Removes the worst cost/R trades | Wider stops |
| C. Size by risk | Raise `maxPositionValuePct` (uses MIS leverage) | 1% budget governs | Larger positions and losses; only after paper results justify it |
| D. Honest labelling | Lower `riskPerTradePct` to ~0.002 | Config matches reality | None; analytics read correctly |

**Human step for option A:** add this line to `apps/backend/src/config/risk.ts` yourself, then run the prompt:

```ts
  /** Reject a trade whose estimated round-trip charges exceed this fraction of its risk (R). */
  maxCostToRiskR: 0.15,
```

### Prompt (option A: cost-to-risk check + blended reward reporting)

```text
Read AGENTS.md, docs/modules.md and docs/rules.md first. Follow every project and safety rule.
Run `npm run check` in apps/backend before finishing. Summarise what changed, contracts touched, tests added.
Do NOT edit src/config/risk.ts — the human has already added `maxCostToRiskR`. If it is missing, stop and say so.

Task: Add a COST_TO_RISK risk check, and report blended reward/risk alongside the existing T2-based check.
Module: risk-manager (+ a new shared pure module for charges)

Context:
- Charges are computed in src/analytics/costs.ts (computeCosts, ratesFor) from config/costs.ts.
  risk-manager must not import from analytics (stay in your module).
- positionSize() in src/risk-manager/sizer.ts returns quantity and riskPerShare.
- Checks live in src/risk-manager/checks.ts and are listed in the exported checks array.

Do:
1. Move the pure charge maths into `src/shared/charges.ts` (computeCharges(buyValue, sellValue, rates),
   ratesFor(date)). Make src/analytics/costs.ts re-export / delegate to it so analytics behaviour and its
   tests are unchanged.
2. Add check `COST_TO_RISK` in checks.ts:
   - estimated charges = computeCharges(qty × entry, qty × t2-or-stop worst case, ratesFor(IST trade date))
     using the larger of the two exit values;
   - risk = qty × riskPerShare; pass if charges / risk ≤ cfg.maxCostToRiskR (+ EPSILON);
   - detail string shows charges ₹, risk ₹, ratio in R.
   - Trade date comes from the injected Clock (no Date.now()).
3. Keep MIN_REWARD_RISK unchanged, but extend its detail string with the blended ratio:
   blended = t1ExitFrac × t1R + (1 − t1ExitFrac) × (t2 − entry)/risk  (read t1ExitFrac and t1R from rules config).
   Do not change pass/fail logic.
4. Add COST_TO_RISK to docs/rules.md risk table and to the analytics rejection-reason labels if they are listed.

Tests:
- Table-driven COST_TO_RISK: the six rows from the review table (prices 300/1500/3000, stops 0.3/0.6/1.2%)
  with capital 200000, maxPositionValuePct 0.25 → 0.3% and 0.6% stops fail at 0.15R, 1.2% stops pass.
- Boundary: ratio exactly 0.15 passes.
- Analytics costs tests still pass unchanged after the move.
- Property test (fast-check): approved decisions always satisfy charges/risk ≤ maxCostToRiskR.

Out of scope: changing any value in risk.ts or rules.ts; sizing formula changes.
```

---

## Issue 5: Empty `sectors`, `events`, `asmGsm`

### Problem

- `config/instruments.ts`: `sectors = {}`, `events = []`.
- `config/restricted.ts`: `asmGsm = []`.

Consequences:

| Rule | Behaviour now |
|---|---|
| F6 same-sector block | `sector === undefined` → always passes; never blocks |
| G7 scheduled event pause | No events → never pauses (RBI policy, budget, etc.) |
| ASM_GSM risk check | Passes everything unless the list is updated by hand |

### Fix

- Move this reference data into versioned JSON files under `apps/backend/data-ref/` (not git-ignored, unlike `data/`), loaded and validated with zod at start-up.
- Warn at start-up when a watchlist symbol has no sector, or when the ASM/GSM file is older than 1 trading day, or when there are no events in the next 30 days.
- You (human) fill the data; the agent builds the loading and checks.

### Data to fill (human)

Sectors for the 12 practice stocks:

```json
{
  "NSE:RELIANCE": "ENERGY", "NSE:HDFCBANK": "BANK", "NSE:ICICIBANK": "BANK", "NSE:SBIN": "BANK",
  "NSE:AXISBANK": "BANK", "NSE:INFY": "IT", "NSE:TCS": "IT", "NSE:BHARTIARTL": "TELECOM",
  "NSE:LT": "INFRA", "NSE:M&M": "AUTO", "NSE:TATASTEEL": "METALS", "NSE:SUNPHARMA": "PHARMA"
}
```

Events: add RBI MPC decision dates, Union Budget, and results dates for watchlist stocks from the official calendars (NSE event calendar, RBI). ASM/GSM: refresh from NSE's surveillance lists each morning.

### Prompt

```text
Read AGENTS.md, docs/modules.md and docs/rules.md first. Follow every project and safety rule.
Run `npm run check` in apps/backend before finishing. Summarise what changed, contracts touched, tests added.

Task: Load sectors, scheduled events and the ASM/GSM list from validated reference files, and warn when
they are missing or stale, so rules F6, G7 and the ASM_GSM check actually work.
Module: config + signal-engine/staticInputs.ts (providers) + orchestrator (start-up checks)

Context:
- config/instruments.ts has empty `sectors` and `events`; config/restricted.ts has empty `asmGsm`.
- ConfigSectors / ConfigEventCalendar in src/signal-engine/staticInputs.ts read them.
- F6 passes when sector is undefined; this must stay true for unknown symbols, but we must warn.

Do:
1. Create apps/backend/data-ref/ (committed, not git-ignored) with:
   - sectors.json: Record<"NSE:SYMBOL", string>
   - events.json: Array<{ name: string; at: ISO-8601 with +05:30 offset; scope?: "ALL" | "NSE:SYMBOL" }>
   - asm-gsm.json: { asOf: "YYYY-MM-DD"; symbols: string[] }
   Seed sectors.json with the 12 symbols given in the review doc; leave events.json and asm-gsm.json
   with valid but empty content (the human fills them).
2. Add zod schemas and a loader `src/config/referenceData.ts` (read once at start-up, deep-frozen).
   Invalid file → fail fast with a clear message naming the file and field (never print secrets).
3. Make the providers read from the loader. Support event `scope`: a symbol-scoped event (e.g. results)
   only pauses that symbol; "ALL" pauses everything (G7).
4. Start-up checks in the orchestrator (AppLogger warn, plus system.alert):
   - any watchlist symbol without a sector;
   - asm-gsm.json asOf older than the previous trading day (use the Clock and IST calendar);
   - no ALL-scope event in the next 30 days (likely forgotten).
5. Update docs/user-manual.md with how to maintain the three files.

Tests:
- Loader: valid files, invalid ISO time, unknown scope, missing file.
- G7 with ALL and symbol-scoped events (inside / outside 15-minute window).
- F6 blocks a second BANK position when sectors are loaded.
- Start-up warnings fire for each stale/missing condition (fake Clock).

Out of scope: downloading lists automatically from NSE (separate task), risk.ts values.
```

---

## Issue 6: Outdated news model id

### Problem

`config/news.ts`: `model: 'claude-haiku-4-5'`. The current Haiku model id is `claude-haiku-5-5`. An outdated id may be retired or give weaker classifications. It is overridable via `ANTHROPIC_MODEL`, but the default should be current.

### Fix

Update the default, keep the env override, and re-run the news evaluation set before and after.

### Prompt

```text
Read AGENTS.md, docs/modules.md and docs/rules.md first. Follow every project and safety rule.
Run `npm run check` in apps/backend before finishing. Summarise what changed, contracts touched, tests added.

Task: Update the default news-scoring model and make model errors visible.
Module: news (+ config/news.ts)

Do:
1. In src/config/news.ts change llm.model default from 'claude-haiku-4-5' to 'claude-haiku-5-5'.
   Keep the ANTHROPIC_MODEL override from config/env.ts.
2. In src/news/anthropicClient.ts: if the API returns a model-not-found / invalid-model error, log it once
   at error level with the model id, emit system.alert, and fall back to neutral scores (existing safe
   behaviour) instead of retrying every poll.
3. Log the effective model id once at news module start-up.
4. Update docs/user-manual.md where the model is mentioned.

Tests:
- Config default is claude-haiku-5-5; env override wins.
- Invalid-model error → single alert, neutral score, no retry storm (fake client).

After merging (human): run `npm run news:eval` with the old and new model ids and compare accuracy.

Out of scope: prompt wording, scoring maths.
```

---

## Issue 7: Dead config keys

### Problem

`config/rules.ts` → `filters.maxSpreadPct: 0.1` and `filters.depthMult: 3` are **not read anywhere**. F5 (spread/depth) is enforced by the risk manager using `risk.maxSpreadPct: 0.001` and `risk.depthMultiple: 3`. The two spread values even use different units (percent vs fraction), so someone could tune the wrong one.

### Prompt

```text
Read AGENTS.md, docs/modules.md and docs/rules.md first. Follow every project and safety rule.
Run `npm run check` in apps/backend before finishing. Summarise what changed, contracts touched, tests added.

Task: Remove unused rule config keys and guard against future dead keys.
Module: config + signal-engine (docs)

Do:
1. Confirm with a repo-wide search that rules.filters.maxSpreadPct and rules.filters.depthMult are unused.
   If so, delete them from src/config/rules.ts.
2. In docs/rules.md §14 (parameters) remove them and add a note under F5:
   "Spread and depth are enforced by the risk manager (risk.maxSpreadPct as a fraction, risk.depthMultiple)."
3. Add a unit test `config/unusedKeys.spec.ts` that walks every leaf key path of `rules` and fails if a path
   string (e.g. "filters.rsiMax" → searches for "rsiMax") does not appear in any non-spec .ts file under src/
   other than config/rules.ts. Allow an explicit, commented allow-list for intentionally unused keys.

Tests: the new spec passes; existing tests unchanged.

Out of scope: risk.ts, behaviour changes.
```

---

## Issue 8: Placeholder capital

### Problem

`risk.ts` → `capital: 200_000` is the README sample value. Sizing, daily loss limit (2%) and all R metrics depend on it.

### Fix (human only)

Edit `apps/backend/src/config/risk.ts` and set your real paper capital. Do this **before** paper trading starts, and do not change it mid-period, so results stay comparable.

Optional agent task (does not touch `risk.ts` values):

```text
Read AGENTS.md first. Do NOT edit values in src/config/risk.ts.

Task: Log the effective risk configuration at start-up and warn if capital is still the sample value.
Module: orchestrator / risk-manager

Do:
1. On start-up, log (AppLogger info) capital, riskPerTradePct, maxPositionValuePct, dailyLossLimitPct,
   maxOpenPositions, maxTradesPerDay and the derived values: risk budget ₹, value cap ₹, daily loss limit ₹.
2. If capital === 200000, log a warning "capital is the README sample value; set your real paper capital".
3. Expose the same numbers on the existing health endpoint under `risk`.

Tests: log/health output for sample and non-sample capital.
```

---

## Issue 9: Nifty "VWAP" naming

### Problem

`src/indicators/vwap.ts` falls back to a mean typical price (time-weighted) when volume is 0, which is correct for the index (agreed design: option 1). But it is still called `vwap` in `regime.ts` and snapshots, so later readers may think the index has a real VWAP.

### Prompt

```text
Read AGENTS.md, docs/modules.md and docs/rules.md first. Follow every project and safety rule.
Run `npm run check` in apps/backend before finishing. Summarise what changed, contracts touched, tests added.

Task: Make the index session average explicit instead of hiding it inside `vwap`.
Module: indicators + signal-engine (regime)

Do:
1. Add `avgKind: "VWAP" | "TWAP"` to IndicatorSnapshot (contracts first: src/types/indicators.ts), set to
   "TWAP" when the session had zero volume (index), else "VWAP".
2. In src/signal-engine/layers/regime.ts rename the Nifty field `vwap` to `sessionAvg` with a doc comment
   ("time-weighted for the index, which has no volume"). Keep behaviour identical.
3. Add config `rules.regime.niftyAvgMode: "TWAP" | "NONE"` (default "TWAP"). With "NONE", the regime ignores
   the price-vs-average condition and uses only EMA9/EMA20 (15m) and the minimum day move, so this can be
   compared in backtests.
4. Record avgKind and niftyAvgMode in regime diagnostics / regime.updated payload for analytics.

Tests:
- Index candles (volume 0) → avgKind TWAP and value equals mean typical price.
- Stock candles → avgKind VWAP, unchanged values.
- Regime with niftyAvgMode NONE vs TWAP on the same inputs.
- Replay determinism test still passes.

Out of scope: risk.ts, other setups.
```

---

## After the fixes

1. Run `npm run check` in `apps/backend` and `npm run check` in `apps/frontend`.
2. Replay at least 5 recorded days (`npm run replay`) and confirm: all prices are tick-valid, all tags ≤ 20 chars, every position has a protected stop, flat by 15:15.
3. Paper trade for several weeks with the real capital set.
4. Export `analytics.trade_facts` and `rule_evaluations` for the next review: expectancy by setup, time bucket and regime, cost drag, and which rules block the most profitable-looking trades.

> This review covers code and configuration. It does not judge whether the strategy will be profitable; only paper-trading results can show that. Not financial advice.
