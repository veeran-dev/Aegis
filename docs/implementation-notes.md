# Implementation notes

Decisions made while implementing [modules.md](./modules.md) where the spec was silent or
ambiguous. Review these; none of them changes a risk limit.

## Contracts
- `NormalizedTick` gained optional `dayOpen`, `dayHigh`, `dayLow` (exchange-reported session
  values). Candles use them to catch extremes that happened between two observed ticks, and the
  09:15 candle uses the official open. This reproduces the existing on-demand SQL candles exactly
  (replay of 2026-12-17 NSE:TCS: 74/74 candles identical in price and volume).
- `LevelsSnapshot` gained `atr5` (previous day's 5m ATR14), the estimate used to merge levels into zones.
- `levels.updated` is in the event catalogue (the spec used it in module 2 but not in the table).
  Its payload is the list of snapshots that changed (one symbol per opening-range update).
- `DailyCandle` type added; daily candles live in `candles` with timeframe `1d`.

## Market data
- **Duplicate ticks:** a tick is a duplicate only if `(second, cumulative volume, price)` repeats.
  The spec's `(token, timestamp, volume)` would drop real price changes because Kite's volume
  field can lag the last price (seen in recorded data at 09:29:59).
- **Volume:** the first tick of a symbol, and a cumulative-volume reset, only set the baseline.
  Pre-open ticks move the baseline so opening trades land in the 09:15 candle.
- **Feed health:** DOWN = socket not connected; DEGRADED = a symbol had no tick for 60 s (measured
  from the later of its last tick and the last reconnect); HEALTHY otherwise.
- **Late start / reconnect:** candles overlapping a gap are stored `dirty` and rebuilt from Kite
  1-minute history after the last affected bucket closes (+15 s). Repaired candles use typical
  price x volume as the VWAP numerator because tick prices are unavailable.
- **No synthetic candles without a price:** a symbol that has not ticked yet gets no flat candle,
  and a 15m candle is only produced when all three 5m candles exist.
- The pipeline is not started by the app yet; the orchestrator (M8) wires it.

## Levels
- Daily trend: `UP` if close > EMA20 and EMA20 is rising vs the previous day; `DOWN` mirror; else `FLAT`.
- Swing high/low: strictly beats the 2 days on each side; both are stored in `dailySwings`.
- Zones: sorted levels closer than `0.25 x ATR5` chain-merge into their average.
- A symbol with fewer than 25 daily candles or without 14 previous-day 5m candles is excluded
  and raises `system.alert`. Levels are never guessed.
- Opening range is read from the stored candles when the 09:25 candle closes; if any is dirty it
  waits for the repair and recomputes once.

## Indicators
- EMA seeds with the SMA of the first `period` values (matches `technicalindicators`); RSI and ATR
  use Wilder smoothing. ATR includes the first bar's `high - low` (the reference library skips it,
  so values converge after ~200 bars).
- `volSma20` includes the current candle; `volRatio = volume / volSma20`. The "same time of day"
  variant from the rules is not implemented.
- Instruments without volume (indices) use the mean typical price as VWAP. **Open question for the
  Nifty regime (rules layer 1):** the index has no true VWAP.
- Values not yet warmed up are `NaN` with `ready = false`; they are stored as NULL.

## Persistence conventions
- Candles, snapshots: persist, then emit. A database failure raises `system.alert` but still emits.
- `candles` upsert never lets a live candle overwrite a backfilled one.

## Signal engine (M3)
Decisions confirmed with the owner: Nifty VWAP = mean typical price of the index; signals are
batched per candle and ranked; Setup B RETEST = LIMIT right after the breakout candle; tick size,
sectors and the event calendar are static config (`config/instruments.ts`).

- **Order of layers** is exactly `state -> L0 gates -> L1 regime -> L2 bias -> L3 setups -> L5 stop
  -> L6 targets -> L4 filters`; `rule.evaluated` is emitted for every evaluation with all results.
- **Batching:** snapshots of one candle are collected until every enabled stock and the index have
  reported (and their 15m on quarter hours) or 2 s pass; then bias/regime update first, stocks are
  evaluated in symbol order, and signals are emitted best score first
  (`volRatio x roomToT2InR x (1 + |news|)`). This also guarantees the 15m bias/regime is fresh on
  15m boundaries, where the 5m and 15m snapshots arrive back to back.
- **Re-emitted (repaired) snapshots never trigger an evaluation**; a dirty 5m snapshot is skipped
  with a logged reason and a dirty 15m snapshot does not update the bias or regime.
- **Added rule parameters** that the rule text states in prose (all in `config/rules.ts`):
  `time.setupEnd` 14:30 (B and C setups), `regime.shockPauseMinutes`, `regime.newsExceptionScore`
  and size (R1-X), `orb.validCandles` 2, `pullback.validCandles` 1, `breakout.retestOffsetAtr`,
  `breakout.testToleranceAtr`, `breakout.breakValidCandles` 2, `engine.batchWindowMs`.
- **Setup B stop:** `L - 0.5 x ATR5` is the structure with a 0.5 ATR buffer (not an additional
  buffer on top), matching rules section 8 and Example 3.
- **B3 "tested":** an earlier candle today reached within `0.1 x ATR5` of the level and no earlier
  candle closed beyond it.
- **F8 "previous candle":** the candle that just closed (the signal candle) is checked for a spike.
- **F5, S5:** spread/depth and the 0.3%-1.5% stop-distance limits need the order quantity or are the
  risk manager's `SPREAD_CHECK` / `MIN|MAX_STOP_DISTANCE`; the engine records them as informational
  results. **F6** passes when a symbol's sector is unknown. S6, S7, T4 and M1-M10 belong to
  execution (`ruleOwnership.ts`; a test checks every rule ID in `docs/rules.md` is implemented or owned).
- `indicators.historySize` is 75 (one full session) so rules can see all of today.
- `LevelsSnapshot` gained `swingHighs` / `swingLows` (breakout levels need the highs only).
- `RuleEvaluation.regime` is optional (the Nifty regime may not exist yet).
- Short setups are generated from the long rules through `setups/mirror.ts`; a property test
  mirrors every long scenario and requires identical rule outcomes and mirrored prices.
- The engine is not started by the app yet (the orchestrator does that in M8) and the news score is
  neutral until M6.

## Risk manager (M4)
- **All checks always run**; a rejection lists every failed check, and `QTY_POSITIVE` is the last one.
  Checks: KILL_SWITCH, DAILY_LOSS_LIMIT, MAX_TRADES_DAY, MAX_OPEN_POSITIONS, ONE_POSITION_PER_SYMBOL,
  SECTOR_LIMIT (open or pending, same sector or business group, unknown sector = related; the engine's
  F6 cannot see two signals of one candle), CAPITAL_AVAILABLE and TOTAL_OPEN_RISK (`portfolio.ts`),
  LOSS_STREAK, TIME_WINDOW, STOP_LOSS_PRESENT, MIN/MAX_STOP_DISTANCE, MIN_REWARD_RISK, COST_TO_RISK, RISK_PER_TRADE,
  MAX_POSITION_VALUE, MARGIN_AVAILABLE, PRICE_SANITY, SPREAD_CHECK, DEPTH_CHECK, CIRCUIT_CHECK,
  ASM_GSM, HIGH_IMPACT_NEWS, SIGNAL_FRESH, COOLDOWN, FEED_HEALTH.
- **Added beyond the spec table:** `DEPTH_CHECK` (the depth half of rule F5, which needs the quantity
  the signal engine does not have) and a consistency rule inside `STOP_LOSS_PRESENT`: the signal's
  `riskPerShare` must equal `|entry - stop|`. Sizing always uses the recomputed risk and clamps
  `sizeMultiplier` to [0, 1], so a signal can never enlarge its own size.
- **Pending approvals:** an approved signal holds a slot (open positions, trades, symbol) until its
  position opens, `signal.expired`, a cancelled/rejected ENTRY order, or `validUntil`. Without this,
  two signals decided back to back could together exceed MAX_OPEN_POSITIONS. `AccountState.pending` was added.
- **Fail closed:** unknown margin, missing quote, missing bid/ask, unknown circuit limits, unknown feed
  state all reject. **Circuit limits are not in the tick stream**, so until the orchestrator loads them
  (Kite quote API via `TickQuoteCache.setCircuits`, or the PaperBroker in M5) every signal is rejected by
  `CIRCUIT_CHECK`. This is deliberate; say so if you would rather skip that check in paper mode.
- **Kill switch:** trips on daily loss (realized after the charges of closed trades + unrealized
  >= 2% of capital), loss streak (3 closed trades that lose after charges),
  repeated broker rejections (3 distinct orders), feed DOWN for 60 s with an open position
  (`feedDownKillSwitchSeconds` was changed from my placeholder 120 to the spec's 60), or `tripManually`.
  It is persisted in `daily_state` (the SQL upsert can only turn it on), restored and re-announced after
  a restart, and has no off switch; a new trading date clears it, also when the process runs overnight. The README's "manual flag file" is not implemented; `tripManually` is
  the hook an operator endpoint can call in M8.
- Read ports for market data: `TickQuoteCache` (from `tick` events), `ConfigRestrictedList`
  (`config/restricted.ts`, ASM/GSM list maintained by hand), `MarginProvider` (Execution/broker, M5).
- `NormalizedTick` gained `depthBuyQty` / `depthSellQty` (5-level book totals).
- ESLint: the risk/execution LLM ban now targets the `news` *module* only, so shared types under
  `src/types` can still be imported. A static test also checks the module has no LLM/News/broker
  imports, no override/force/bypass switch, and no way to clear the kill switch.
- `risk.approved`/`risk.rejected` carry `correlationId = signal.id`; the Logger table writers
  (`signals`, `risk_decisions`, ...) are still to be added with the orchestrator.

## M5 Execution (paper)

- Orders only leave through `OrderGateway` (idempotent by tag `signalId:KIND`, one rate limiter, retries for stops). Static test `execution/safety.spec.ts` enforces it, plus no LLM/News imports.
- The broker's order book is the truth: broker updates are only hints and trigger a re-read (`applyTruth`); `planReconcile` compares positions and orders after a feed recovery.
- Entry = SL (trigger = entry, limit = +0.1%) or LIMIT. Protective stop = SL-M `signalId:STOP`. A stop that cannot be placed after retries closes the position at market (`UNPROTECTED`) with a critical alert.
- Breakeven after T1 = entry + the remaining shares' actual charges + `breakevenSlippagePct` (0.05%), at most `breakevenMaxT1Frac` (half) of the way to T1.
- Positions the executor did not open are emitted as `position.opened` with a `manual:` signalId so Risk counts them.
- `Executor.settle()` waits until the work chain is quiet (work enqueues more work).
- Long/short mirror helper moved to `src/shared/direction.ts` (used by signal-engine and execution).

Open items (go to M8):
- No DB persistence for `orders`/`positions`/`position.closed`; no Pg `OpenPositionReader` yet.
- PaperBroker margin and circuit limits are not yet fed to Risk (`TickQuoteCache.setCircuits`, a margin provider via `gateway.availableMargin`).
- Manual flag-file kill switch is not implemented (`tripManually` hook only).

## M8 Orchestrator (paper wiring)

- `src/orchestrator/tradingSystem.ts` is the composition root (no I/O of its own): builds every module on one `InProcessBus`, attaches the quote cache and PaperBroker feed before Risk/Execution, and runs `startDay()` = history load, levels, indicators, signal engine, risk, executor, circuits, pipeline, then schedules square-off (rules `time.squareOff`) and close (`market.session.close`). A time already past at start is skipped, never fired late.
- `TradingRuntime` (Nest) is opt-in: `TRADING_ENABLED=true`. It starts the day when the collector first reports `connected` (after the Kite login). Paper only; any other `TRADING_MODE` refuses to start until a live broker exists.
- Circuit limits come from the Kite quote API (`MarketDataService.circuitLimits`) at day start. A symbol without valid limits stays unset, so Risk keeps rejecting it.
- `MARKET_DATA_WATCHLIST` must include `NSE:NIFTY 50` (regime) and drives both the collector and the traded stocks. `/health` reports feed, running state, kill switch, open positions and event-logger stats.
- Restart mid-day loses paper positions (no Pg `OpenPositionReader` yet).

Not done in M8 (needs M7 schema work): domain table writers (signals, risk_decisions, orders, positions, rule_evaluations); every event is already persisted in `event_log`. The multi-week paper run is operational, not code.

## M6 News

- `src/news/`: `NseAnnouncementSource` (NSE API with session cookie), `SymbolMapper` (watched stocks only), `isRoutine` keyword filter, `buildUserPrompt` (text in `"""` delimiters, delimiter inside text neutralised), `NewsScorer` (zod validation, one retry, neutral confidence-0 fallback, never throws), `NewsService` (poll 08:30-15:30 IST, dedupe by hash, restores today's ids on restart), `NewsBook` (effective score: sentiment x impact weight x confidence x 90-min half-life decay, clamped).
- The LLM sits behind `LlmClient`; `AnthropicClient` uses the Messages API via `fetch` (model `claude-haiku-4-5`, override `ANTHROPIC_MODEL`). It needs a billed API key (`ANTHROPIC_API_KEY`); a Claude Pro subscription does not include API access. Without the key, news stays neutral.
- News only informs: risk and execution already react to `news.scored`; static tests keep news from importing risk/execution.
- Migration 005 adds `news_scores.raw_response` (audit).
- `npm run news:eval` scores `src/news/evalSet.ts` with the real model. The 24 cases are hand-written starters; replace them with ~50 real filings you have labelled before trusting the accuracy number.
- Not done: company context (market cap, revenue) is not passed to the prompt yet; BSE feed not implemented (NSE only); NSE may block server requests, which only means no news (logged, neutral).

## M7 Analytics

- `logger/DomainWriter` writes `signals`, `risk_decisions`, `orders`, `positions`, `rule_evaluations` from bus events, serialised in event order. A failed write is logged, never thrown. Positions/orders of manual (non-UUID) signals are skipped (FK).
- `src/analytics/`: pure `computeCosts`/`ratesFor` (effective-dated rates in `config/costs.ts`), `buildTradeFact` (R, slippage, MAE/MFE, time/news/alignment buckets), `summarize`, `equityCurve`, `maxDrawdown`, `dailySharpe`, `breakdown`. `AnalyticsEtl.runDay` rebuilds one day's rows in `analytics.trade_facts` in one transaction (migration 006). It runs automatically after the 15:30 wind-down and on demand via `POST /api/analytics/etl?date=&mode=`.
- API (in the same Nest app): `GET /api/analytics/{summary,equity,breakdown?by=,trades}` with `mode, from, to, symbol, setup` filters, validated with zod. Modes are never mixed. Dashboard: `/chart/dashboard.html`.
- Decisions: gross P&L is the executor's `realizedPnl` (it already handles partial exits); regime and news bucket come from the stored signal, so there is no look-ahead; the STOP exit slippage uses the stop in force at close, so breakeven stops are not counted as slippage.
- Verify `config/costs.ts` against your broker's charges page before reading net P&L.
- Not built: Fastify/React/Vite (Nest + a static page instead), read-only DB role, `signal_facts` funnel, trade replay chart, backtest runs, daily_state cash-flow rows, materialised views.

## Practice mode

- `signal-engine/practice.ts` (pure) runs after `evaluateStock` when it gave no signal and `rules.practice.enabled`; it writes its own `rule_evaluations` row (P1–P6), so the funnel's "Checked" count is slightly higher on days it looks at an entry.
- Switched on by `PRACTICE_MODE=on` (runtime) or the `practice` experiment (replays). `loadTradingEnv` and `createTradingSystem` both refuse it in live mode.
- Contract change: `SetupName` gains `PRACTICE_GAP` and `PRACTICE_ORB`; `Position.setup` is optional and only set by `PgExecutionStore.loadOpen`, so a restored practice trade keeps its fixed exits (`PositionCtx.fixedExits`).
