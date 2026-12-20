# Market desk dashboard

A local, read-only React dashboard for the existing market collector and paper
runtime. It does not expose order, risk, watchlist, or analytics write actions.

Start the backend using its [setup instructions](../backend/README.md), then:

```sh
cd apps/frontend
npm ci
npm run dev -- --port 5173 --strictPort
```

Open the localhost URL printed by Vite. Its development server binds only to
`127.0.0.1` and proxies read-only requests to the backend at `127.0.0.1:3000`.
Do not expose either server remotely without authentication and authorization.
The navigation links in all three pages assume Market Desk is on port 5173.
If that port is in use, stop the other process or open the Vite URL directly
when using a different port.

Run `npm run check` for type checking, lint, tests and a production build.
The build is not currently integrated with the backend static server.

## Data and limitations

- Prices and the recent tape come from the collector's existing stream, which
  publishes ticks after they are saved. Quotes appear only after this page
  receives a tick; the initial snapshot is not a last-price lookup.
- The tape is a bounded, best-effort view of the latest 200 ticks across all
  instruments, not complete history. Reconnection cannot recover missed ticks.
  Pausing freezes only the displayed sample. A gap or viewer overload remains
  visible as a warning until the page is reloaded.
- The chart uses the existing on-demand observed-tick candles. They are not the
  pipeline's candles. Late starts, missing timestamps, gaps and storage
  failures can make prices and volume incomplete, and late ticks can alter
  closed candles.
- Feed freshness, collector connection, dashboard connection and trading
  runtime are independent. The health endpoint supplies a default kill-switch
  value when the runtime is not running, so the dashboard shows it as unknown
  in that state. It does not infer a position or risk decision.
- Signal/risk explanations, persisted-tick history and lossless catch-up have
  not been implemented. See [the dashboard plan](../../plans/live-dashboard.md)
  for the remaining work and acceptance criteria.
