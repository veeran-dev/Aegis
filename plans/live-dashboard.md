# Live watchlist dashboard

## Problem and approach

Build a read-only React + Vite + TypeScript dashboard for an operator/developer to see the live market stream and understand what the trading pipeline did, why it did or did not produce a signal, and what happened afterward. Use the existing configured watchlist, market collector, trading event bus, persistence and analytics; do not make the browser a trading decision-maker. Roll out a useful operational MVP first, then deeper diagnostics and historical analysis.

The user selected a new React frontend, a complete scrollable tick tape, existing strategy signals as recommendations, and a phased delivery. “Complete” means all ticks **persisted by this application** and available for the selected session, not every exchange tick: collector outages, late starts and storage failures can leave irrecoverable gaps. Historical navigation uses bounded pages and virtualized rendering, not unbounded browser memory.

## Current state and constraints

- `apps/frontend` is empty. The Nest app serves a plain JS candle chart at `/chart/` and an analytics page at `/chart/dashboard.html`; preserve those pages during the MVP.
- `GET /market-data/status` gives one configured watchlist and freshness; `GET /market-data/stream` publishes ticks after persistence, but provides no persisted row ID, historical paging, resume cursor or SSE event ID. The collector's `lastGap` is only the latest in-memory gap. There is no scanner-backed or multi-list watchlist UI yet.
- `GET /market-data/candles` is an observed-tick chart, distinct from the trading pipeline's persisted candles and indicator snapshots. Its closed candles may change after late ticks; gaps and incomplete volume are possible. Trading candles can also be dirty or backfilled. Never present these two sources as interchangeable.
- `GET /health` exposes limited runtime and feed status. `TRADING_ENABLED` is opt-in; the runtime currently supports **paper only** and starts after feed connection. The collector may be live while the trading pipeline is disabled or not ready. Midday restart loses paper positions. Do not equate “live data” with live brokerage, pipeline readiness, or trading authorization.
- Existing bus contracts include indicators, levels, news, rule evaluations, signals, risk decisions, orders, positions and alerts. Domain tables and `event_log` provide some history, but writes can fail; manual-signal orders/positions are skipped by the domain writer. There is no dashboard event stream or complete per-symbol current-state projection yet.
- Analytics already exposes summary, equity, breakdown and trades, with daily ETL; its data is not inherently intraday-live. Existing ETL POST is outside the read-only dashboard. Cost assumptions must be verified before trusting net figures.
- `docs/rules.md` and `docs/modules.md` are the source for rule IDs, trading safety and the candle-close decision cadence; the current implementation and `docs/implementation-notes.md` determine what is really available. Never invent scanner scores, readiness, risk approval, price levels, rule outcomes, stop protection, P&L or feed completeness.

## MVP: live operations and explanation

### 1. Operator overview

- Header: prominent `PAPER` mode, market/session time in IST, trading runtime enabled/running, feed and dashboard connection status, kill-switch state when known, and timestamps/age of last updates. Label unknown explicitly. Live market prices do not imply live trading.
- Watchlist table: one row per configured instrument, latest persisted price, change when supplied, bid/ask and spread when available, exchange and receipt timestamps, freshness, latest evaluation/signal/risk status and last update. Highlight stale, missing, disconnected and inactive-session states without interpreting stale as proof of failure. Select a symbol for detail; distinguish the index used for regime from traded stocks.
- Observational chart for the selected symbol: existing 5m/15m observed-tick candles with source, forming/closed and incomplete-volume/gap warnings. If trading pipeline candle and indicator data are later overlaid, identify their distinct provenance and dirty/backfill state.

### 2. Tick tape

- Show every persisted tick for the selected watchlist instrument/session in receipt order, including exchange and receipt times, price, cumulative volume, bid/ask and optional expandable packet/depth fields when provided. Explicitly label null/missing data; provide pause/follow-latest and scrolling through older pages.
- Add a validated, read-only tick history API using stable keyset pagination anchored to the persisted row identity; include session/date, instrument, page limit and cursor. Return the durable identifier from the collector's existing serialized save path so live and historical events can deduplicate without relying on timestamps or price. Check TimescaleDB key/index requirements and use an additive migration only if required by query plans.
- Use one all-watchlist SSE connection for live ticks/status, extending the existing contract compatibly to carry the persisted cursor. Define a snapshot/high-water-mark plus live-buffer/catch-up protocol with explicit ordering, deduplication and recovery on reconnect; if the recovery range cannot be fetched, show a visible incomplete-range warning rather than silently skipping. Handle equal timestamps, delayed ticks, reconnects and slow viewers; no unbounded queues, DOM nodes or client memory.
- Describe exactly what the application persisted and known gaps; do not claim exchange completeness, fabricate missing ticks or imply a successful cursor catch-up repairs an upstream feed gap.

### 3. Signal and risk explanation

- Per symbol: show the latest actual `rule.evaluated` outcome, evaluation time, bias, regime, attempted setups, and reported rule IDs/details; distinguish pass, fail, informational, unevaluated and unavailable. Explain the recorded reason for skipped evaluations; never assume a non-emitted rule passed or that absence of a signal means failure.
- Show strategy-created signals with side, setup, entry type/level, stop, targets, validity, rule version, timestamp and news score. Label these algorithmic signals, not advice or predictions. Clearly separate `signal created`, `risk approved/rejected`, `expired`, order state and position state; link records by `signalId`/correlation ID. Show every reported risk check and identify missing or delayed decisions as unknown, not approved.
- Expose read-only, mode/date/symbol-filtered snapshots and a low-frequency bus-event stream through a dedicated Nest dashboard read model. Use existing bus envelopes and owner-provided read interfaces; add typed contracts in `src/types` and `src/bus/events.ts` first only when an event/field is truly missing, then update producers and consumers. Avoid cross-module direct calls and avoid rerunning rules in the UI.
- Snapshot-plus-stream synchronization must prevent missed or duplicated events at initial connection and after reconnect; reconcile from available durable records with event IDs and show delay, gaps or unavailable history when persistence cannot establish completeness. The projector must not block trading, and slow or disconnected clients cannot backpressure the bus.
- Display open position/order/protective-stop information only if supplied by an authoritative, timestamped source; distinguish reported order status from confirmed broker protection. Surface manual-position exclusions and restart/persistence limitations rather than showing false “flat” or “protected” states.

### 4. Reliability and safety UX

- Explicit loading, empty, stale, disabled, disconnected, partial and error states; reconnection and retry are visible. Display the difference between collector connection, tick freshness, trading feed health and dashboard connection. Provide accessible text labels, keyboard navigation and non-colour-only status.
- Dashboard is local/read-only by default: React dev server binds localhost and proxies to the existing localhost Nest backend; production uses same-origin static delivery or equivalent local deployment. No credentials in the client, no write APIs, order controls, risk overrides, live-mode toggles or ETL action. If remote access is ever added, require authentication/authorization first.
- Use market/strategy timestamps in IST, prices in INR and clear units. Throttle rendering of high-frequency ticks, not the persisted tape or trading pipeline.

## Later phases

1. **Deeper troubleshooting:** searchable per-symbol event timeline; chart markers for evaluations/signals/risk/order lifecycle; 5m/15m indicator snapshots, levels, dirty/repair provenance, Nifty regime and source-linked news with confidence/fallback status. Rule-failure counts and near misses require actual evaluation history and honest coverage; show missing fields as unknown. Do not expose raw prompts, credentials or sensitive internal errors.
2. **Improvement and review:** mode-separated historical signal funnel and rule/risk rejection counts, trade detail/replay, and setup/symbol/time/regime breakdowns where supported by recorded facts. Reuse existing analytics API; extend it only for supported facts. Mark ETL freshness, samples and estimated costs; show sample sizes and low-sample warnings. Treat any blocked-trade counterfactual or parameter ablation as a separately specified offline replay, not an observed result or live risk bypass. Validate proposed improvements out-of-sample and in paper mode; never adjust risk limits from the dashboard.
3. **Optional future watchlist capabilities:** scanner provenance, rankings, multiple named lists and management only after their underlying contracts exist and a separate scope decision is made. Remote access and true live brokerage are also explicitly outside this plan.

## Implementation todos

1. **Define dashboard contracts and data provenance.** Inventory concrete payloads and available persistence; specify typed read DTOs, instrument/mode/date semantics, identity/cursors, unavailable states and secure boundaries. Identify any event contract changes before producer work.
2. **Add reliable read-only tick history and delivery.** Extend the collector/store/controller compatibly for persisted tick IDs, bounded keyset history and reconnect/catch-up; preserve collector behavior and measure/query indexing. Unit and integration test equal timestamps, boundary races, duplicates, disconnections, backpressure and storage errors.
3. **Add trading observation projections.** Wire a non-blocking read-only snapshot and event channel via the existing bus and owner interfaces, plus durable lookups for the selected mode/date/symbol. Test rule/signal/risk/order correlation, missing and out-of-order events, disabled runtime and persistence gaps.
4. **Create React dashboard shell.** Scaffold `apps/frontend` with strict TypeScript, local proxy/static deployment, typed API client and existing-doc stack where justified; retain current static pages. Implement global status, configured watchlist, routing/selection and accessible loading/error/stale UI.
5. **Build tick tape and chart.** Virtualized paged tape, follow/pause, reconnect/catch-up, all-watchlist quotes, source-labelled 5m/15m chart and data-quality warnings.
6. **Build decision detail.** Implement signal/risk timeline and rule inspection, explicit lifecycle/unknown states and available positions/protection display without implying broker verification.
7. **Verify and document.** Add deterministic unit, API/e2e and frontend tests with fake tick/bus streams; cover market closed, missing timestamps, no trading runtime, stale data, reconnect, burst/slow clients, dirty candles, absent/rejected/expired signals and mode isolation. Run frontend typecheck/lint/tests/build and `npm run check` in `apps/backend` where feasible. Update setup, data-source limitations, read-only guarantees and recovery semantics; review diff and test manually with fakes/paper data only.
8. **Plan later analytics separately.** After MVP, use actual event coverage to prioritize diagnostics and analytics listed above; do not promise unavailable historical data.

## Acceptance criteria

- Every configured symbol is visible or explicitly awaiting data; selecting it shows the latest persisted tick and scrollable persisted-tick history for the selected session. The screen does not imply a scanner or multiple named watchlists exists.
- Under controlled uninterrupted collection and simulated viewer reconnect, persisted ticks in the tested interval appear exactly once in receipt/identity order across live and paged views; a database query confirms no persisted row is omitted. At high rate, UI memory and rendered rows stay bounded and slow viewers cannot disrupt collection or trading.
- For a test scenario with a skipped evaluation, created signal, risk rejection, approval/expiry and order/position updates, the dashboard shows only emitted facts with correct correlation, labels and timestamps; absent data remains unknown. Data from different trading modes never mixes.
- A disconnected feed, storage failure, late start, missing timestamp, unknown runtime state or unrecoverable history produces a clear warning. Observed-tick chart values are not represented as authoritative pipeline candles; stale/dirty data never appears fresh/clean.
- No browser action places orders, changes watchlists/risk/kill-switch state, or triggers ETL. No tests access a live broker. Existing chart, analytics endpoints and collector behavior remain compatible.

## Considerations

- The full-tape requirement can increase database load and retention needs. Set validated page-size and client-buffer limits in configuration, test representative bursts, and describe existing retention explicitly; do not silently truncate the selected session.
- Current `market_ticks` has a composite `(received_at, id)` primary key and existing `(instrument, received_at)` index; design pagination for a deterministic total order and the actual serialized write path. An SSE ID must refer to a successfully committed row, not a pre-save event.
- Event logging and domain persistence are asynchronous and can be delayed or fail; snapshots need explicit provenance/freshness and cannot assume durable tables and bus state are atomically synchronized. The plan must not claim lossless trading-event replay unless such a guarantee is implemented and tested.
- Documentation contains older implementation notes; verify runtime wiring and actual DTOs while implementing. Any new cross-module event or field must be called out in the implementation summary.
