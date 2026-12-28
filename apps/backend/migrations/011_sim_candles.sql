-- Downloaded history for the simulator only (npm run history:download).
-- Kept apart from `candles`, which holds what Aegis itself saw and used.
CREATE TABLE IF NOT EXISTS sim_candles (
  symbol     TEXT NOT NULL,
  timeframe  TEXT NOT NULL CHECK (timeframe IN ('1m', '1d')),
  -- Candle start; IST midnight for daily candles.
  start_ts   TIMESTAMPTZ NOT NULL,
  open       NUMERIC(18, 2) NOT NULL,
  high       NUMERIC(18, 2) NOT NULL,
  low        NUMERIC(18, 2) NOT NULL,
  close      NUMERIC(18, 2) NOT NULL,
  volume     BIGINT NOT NULL CHECK (volume >= 0),
  PRIMARY KEY (symbol, timeframe, start_ts),
  CHECK (low <= open AND low <= close AND high >= open AND high >= close)
);
