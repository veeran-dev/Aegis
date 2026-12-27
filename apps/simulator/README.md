# Trading simulator UI

Two tabs:

- **Test a setup:** change switches and settings, run them over one or more days next to the current rules, and see
  the profit after charges, the trades and what stopped the rest.
- **Watch a day:** one day step by step, with the live log.

Days come from recorded ticks (`market_ticks`) or from downloaded 1-minute candles (`npm run sim:download`). How to use
it: "Simulator" in `docs/user-manual.md`.

Every run goes through the whole trading pipeline, with pause, resume,
step and speed controls, a live log, the decision funnel, near misses and what-if rule overrides.

```bash
cd apps/backend && npm run sim        # API on 127.0.0.1:3100 (DB read-only, everything in memory)
cd apps/simulator && npm install && npm run dev   # UI on http://127.0.0.1:5174
```

Headless (no UI): `cd apps/backend && npm run sim -- --date 2026-12-22 --symbol NSE:HAL [--set breakout.minVolRatio=1.2]`.
Logs: `apps/backend/logs/sim/<date>_<symbols>_<time>.log` (NDJSON, debug level).
