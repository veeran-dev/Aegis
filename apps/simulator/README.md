# Trading simulator UI

Replays one recorded day (ticks from `market_ticks`) through the whole trading pipeline, with pause, resume,
step and speed controls, a live log, the decision funnel, near misses and what-if rule overrides.

```bash
cd apps/backend && npm run sim        # API on 127.0.0.1:3100 (DB read-only, everything in memory)
cd apps/simulator && npm install && npm run dev   # UI on http://127.0.0.1:5174
```

Headless (no UI): `cd apps/backend && npm run sim -- --date 2026-12-22 --symbol NSE:HAL [--set breakout.minVolRatio=1.2]`.
Logs: `apps/backend/logs/sim/<date>_<symbols>_<time>.log` (NDJSON, debug level).
