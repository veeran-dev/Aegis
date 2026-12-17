# Market candles

The chart builds 5-minute and 15-minute intraday candles from locally recorded
Kite ticks. Candles are calculated **on demand**; they are not stored as
separate records, and the application does not fetch historical Kite candles.

## Data flow

1. A successful Kite login starts the collector for `MARKET_DATA_WATCHLIST`.
2. The Kite WebSocket requests full-mode data and decodes each tick, including
   its last price, exchange timestamp and cumulative traded volume when present.
3. The collector saves ticks to the `market_ticks` table before publishing them
   to stream viewers. A storage failure stops collection.
4. The candles endpoint queries the stored ticks and calculates 5-minute
   candles. The service aggregates these into 15-minute candles when requested.
5. The chart listens for persisted tick events and refreshes the candle query.
   Closing the chart does not stop tick collection.

## Which ticks are used?

For the requested instrument, the database query uses ticks whose:

- Receipt time falls within the current calendar day in `Asia/Kolkata`.
- Exchange timestamp falls within today's session, from 09:15 inclusive to
  15:30 exclusive, IST. Ticks without an exchange timestamp are excluded.

Ticks are ordered by exchange timestamp, then receipt time and database ID.
The receipt time and ID break ties when ticks have the same exchange timestamp.
Only the selected instrument from the active watchlist can be requested.

## Five-minute candles

Exchange timestamps are bucketed on 5-minute boundaries aligned to 09:15 IST:
09:15-09:20, 09:20-09:25, and so on. The start is inclusive and the end is
exclusive.

For the observed ticks in each bucket:

| Field | Calculation |
|---|---|
| `open` | Last price of the first ordered tick |
| `high` | Highest last price |
| `low` | Lowest last price |
| `close` | Last price of the last ordered tick |
| `tickCount` | Number of recorded ticks |
| `volume` | Sum of valid changes in cumulative traded volume |

### Volume calculation

Kite's `volumeTraded` is cumulative. For each tick, the query compares it
with the previous ordered tick for the same instrument, including the previous
bucket. A non-negative difference is added to the current bucket's volume.
When either value is missing or the cumulative value decreases, that tick adds
zero and the bucket's `volumeComplete` is `false`. The next tick is compared
with the most recent tick, including a reset value.

For example, cumulative volumes `100, 110, 108, 115` contribute
`0, 10, 0, 7`: volume is `17`, and `volumeComplete` is `false`. The first
tick has no previous value and therefore marks its bucket incomplete. Index
and lower-mode packets may not contain cumulative volume.

`volumeComplete: true` only means the observed ticks had valid, non-decreasing
volume comparisons. It does **not** prove that no ticks were missed. In
particular, a difference spanning a feed gap can include trades from that gap.

## Fifteen-minute candles

The service groups the observed 5-minute candles into 15-minute boundaries
aligned to 09:15 IST. It uses the first open, highest high, lowest low and last
close, and sums volume and tick counts. The forming 5-minute candle is included.
`volumeComplete` is true only when all three 5-minute buckets are present and
each reports complete volume.

No flat or synthetic candle is created for an empty bucket. A 15-minute candle
can therefore contain fewer than three observed 5-minute candles.

## Forming and closed candles

`closed` is computed when the endpoint is requested. It becomes `true` once
the server clock reaches the bucket end plus a 1.5-second grace period. This
does not freeze the candle or emit a separate close event: a subsequently
recorded late tick can change a previously returned candle.

## View the chart and API

Follow the [backend setup and login instructions](../../README.md), then open
the [local chart](http://127.0.0.1:3000/chart/). Select an active watchlist
instrument and either timeframe. The chart requests fresh candles after tick
events, coalescing refreshes over five seconds, and also refreshes around the
forming candle's closing time.

```bash
curl 'http://127.0.0.1:3000/market-data/candles?instrument=NSE%3ATCS&timeframe=5m'
```

`timeframe` must be `5m` or `15m`. The response is an array ordered by bucket
start; timestamps are ISO 8601 UTC strings. An empty array means no qualifying
ticks were found for today's session.

```json
[
  {
    "start": "2026-12-17T03:45:00.000Z",
    "end": "2026-12-17T03:50:00.000Z",
    "open": 100,
    "high": 105,
    "low": 98,
    "close": 102,
    "volume": 17,
    "volumeComplete": false,
    "tickCount": 4,
    "closed": true
  }
]
```

## Limitations

These are **observed-tick candles**, not guaranteed complete exchange candles.
A late start, disconnect, storage failure, missing exchange timestamp or lack
of recorded history can leave prices and volume incomplete. Missing ticks are
not replayed. A live or fresh feed status does not establish historical
completeness. The chart is for observation, not trading or risk decisions.

The implementation is in [market-tick.store.ts](./market-tick.store.ts),
[candle.service.ts](./candle.service.ts) and
[chart.js](../../public/chart.js).

## Trading-pipeline candles (event-driven)

Separately from the on-demand chart candles above, the trading pipeline builds
candles incrementally and publishes them on the event bus
([docs/modules.md](../../../../docs/modules.md), module 1):

```text
collector tick -> kiteTickerAdapter -> TickCleaner -> CandleBuilder (5m)
               -> FifteenMinuteAggregator (15m) -> candles table -> candle.closed
status events  -> FeedHealthMonitor -> feed.health
reconnect      -> dirty candles -> CandleBackfiller (Kite 1m) -> candle.repaired
```

- **Cleaning:** a tick is dropped if its `(second, volume, price)` repeats or
  it is older than the last one; volume is the non-negative change in the
  cumulative day volume (the first tick, and a reset, only set the baseline).
- **Buckets:** 5 minutes aligned to 09:15 IST from exchange time only. A candle
  closes on a later-bucket tick or at `bucketEnd + 1.5 s`, exactly once; empty
  buckets become flat zero-volume candles. The exchange's day high/low widen
  the candle when a new extreme happened between ticks, and the official open
  is used for the 09:15 candle (same rules as the on-demand SQL).
- **Gaps:** candles overlapping a disconnect (or a late start) are stored with
  `dirty = true` and are rebuilt from Kite 1-minute history (`source =
  'backfill'`); repair runs after the last affected bucket closes.
- **Persist then emit:** each candle is upserted into `candles` before
  `candle.closed`; a database failure raises `system.alert` but does not stop
  the event.

`MarketPipeline` is not started by the app yet (the orchestrator does that in a
later milestone). Replay a recorded day through it from `market_ticks`:

```bash
npm run replay -- --instrument NSE:TCS --date 2026-12-17 --twice
# optional: --out candles.json, and against Kite historical candles while the
# backend is running and logged in (today's session only):
npm run replay -- --instrument NSE:TCS --date $(date +%F) \
  --reference-url http://127.0.0.1:3000 --volume-tolerance 1
```

`--twice` fails unless two runs produce byte-identical output.
