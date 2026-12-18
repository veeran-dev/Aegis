-- Derived analytics; safe to drop and rebuild with the ETL.
CREATE SCHEMA IF NOT EXISTS analytics;

CREATE TABLE IF NOT EXISTS analytics.trade_facts (
  position_id UUID PRIMARY KEY,
  mode TEXT NOT NULL CHECK (mode IN ('backtest', 'replay', 'paper', 'live')),
  trade_date DATE NOT NULL,
  symbol TEXT NOT NULL,
  setup TEXT NOT NULL,
  net_pnl NUMERIC(14, 2) NOT NULL,
  r_multiple NUMERIC(10, 4) NOT NULL,
  fact JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS trade_facts_mode_date_idx
  ON analytics.trade_facts (mode, trade_date);
