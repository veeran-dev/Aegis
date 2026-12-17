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
