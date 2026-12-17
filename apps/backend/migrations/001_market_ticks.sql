CREATE EXTENSION IF NOT EXISTS timescaledb;

CREATE TABLE IF NOT EXISTS market_ticks (
  received_at TIMESTAMPTZ NOT NULL,
  id BIGINT GENERATED ALWAYS AS IDENTITY,
  exchange_timestamp TIMESTAMPTZ,
  instrument TEXT NOT NULL,
  instrument_token BIGINT NOT NULL,
  last_price NUMERIC(18, 2) NOT NULL CHECK (last_price >= 0),
  PRIMARY KEY (received_at, id)
);

SELECT create_hypertable('market_ticks', by_range('received_at'), if_not_exists => TRUE);

CREATE INDEX IF NOT EXISTS market_ticks_instrument_received_at_idx
  ON market_ticks (instrument, received_at DESC);
