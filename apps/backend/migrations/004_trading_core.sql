-- Trading pipeline core tables (milestone M0).
-- Additive only: existing market_ticks / fundamental_reports are untouched.
-- Every domain table carries `mode` so paper and live data never mix.

CREATE TABLE IF NOT EXISTS candles (
  symbol TEXT NOT NULL,
  timeframe TEXT NOT NULL CHECK (timeframe IN ('5m', '15m', '1d')),
  start_ts TIMESTAMPTZ NOT NULL,
  open NUMERIC(18, 2) NOT NULL,
  high NUMERIC(18, 2) NOT NULL,
  low NUMERIC(18, 2) NOT NULL,
  close NUMERIC(18, 2) NOT NULL,
  volume BIGINT NOT NULL CHECK (volume >= 0),
  vwap_numerator NUMERIC(28, 2) NOT NULL DEFAULT 0,
  tick_count INTEGER NOT NULL DEFAULT 0,
  dirty BOOLEAN NOT NULL DEFAULT FALSE,
  source TEXT NOT NULL DEFAULT 'live' CHECK (source IN ('live', 'backfill')),
  PRIMARY KEY (symbol, timeframe, start_ts),
  CHECK (low <= open AND low <= close AND high >= open AND high >= close)
);
SELECT create_hypertable('candles', by_range('start_ts'), if_not_exists => TRUE);

CREATE TABLE IF NOT EXISTS event_log (
  ts TIMESTAMPTZ NOT NULL,
  event_id UUID NOT NULL,
  event TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('backtest', 'replay', 'paper', 'live')),
  source TEXT NOT NULL,
  correlation_id TEXT,
  payload JSONB NOT NULL,
  PRIMARY KEY (ts, event_id)
);
SELECT create_hypertable('event_log', by_range('ts'), if_not_exists => TRUE);
CREATE INDEX IF NOT EXISTS event_log_event_ts_idx ON event_log (event, ts DESC);
CREATE INDEX IF NOT EXISTS event_log_correlation_idx
  ON event_log (correlation_id, ts) WHERE correlation_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS daily_state (
  trade_date DATE NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('backtest', 'replay', 'paper', 'live')),
  starting_capital NUMERIC(14, 2) NOT NULL,
  realized_pnl NUMERIC(14, 2) NOT NULL DEFAULT 0,
  trades_taken INTEGER NOT NULL DEFAULT 0,
  losses_in_a_row INTEGER NOT NULL DEFAULT 0,
  kill_switch BOOLEAN NOT NULL DEFAULT FALSE,
  kill_reason TEXT,
  kill_at TIMESTAMPTZ,
  PRIMARY KEY (trade_date, mode)
);

CREATE TABLE IF NOT EXISTS levels_daily (
  symbol TEXT NOT NULL,
  trade_date DATE NOT NULL,
  day_type TEXT NOT NULL,
  snapshot JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (symbol, trade_date)
);

CREATE TABLE IF NOT EXISTS indicator_snapshots (
  symbol TEXT NOT NULL,
  timeframe TEXT NOT NULL CHECK (timeframe IN ('5m', '15m')),
  ts TIMESTAMPTZ NOT NULL,
  open NUMERIC(18, 2) NOT NULL,
  high NUMERIC(18, 2) NOT NULL,
  low NUMERIC(18, 2) NOT NULL,
  close NUMERIC(18, 2) NOT NULL,
  volume BIGINT NOT NULL,
  vwap NUMERIC(18, 4),
  ema9 NUMERIC(18, 4),
  ema20 NUMERIC(18, 4),
  rsi14 NUMERIC(8, 4),
  atr14 NUMERIC(18, 4),
  vol_sma20 NUMERIC,
  vol_ratio NUMERIC(10, 4),
  candle_body_pct NUMERIC(8, 4),
  ready BOOLEAN NOT NULL,
  dirty BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (symbol, timeframe, ts)
);
SELECT create_hypertable('indicator_snapshots', by_range('ts'), if_not_exists => TRUE);

CREATE TABLE IF NOT EXISTS announcements (
  id TEXT PRIMARY KEY,
  exchange TEXT NOT NULL CHECK (exchange IN ('NSE', 'BSE')),
  symbol TEXT,
  company_name TEXT,
  subject TEXT NOT NULL,
  body TEXT,
  published_at TIMESTAMPTZ NOT NULL,
  fetched_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS news_scores (
  announcement_id TEXT PRIMARY KEY REFERENCES announcements (id),
  mode TEXT NOT NULL CHECK (mode IN ('backtest', 'replay', 'paper', 'live')),
  symbol TEXT NOT NULL,
  category TEXT NOT NULL,
  sentiment NUMERIC(4, 3) NOT NULL CHECK (sentiment BETWEEN -1 AND 1),
  impact TEXT NOT NULL CHECK (impact IN ('LOW', 'MEDIUM', 'HIGH')),
  confidence NUMERIC(4, 3) NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  key_facts JSONB NOT NULL DEFAULT '[]',
  summary TEXT NOT NULL,
  published_at TIMESTAMPTZ NOT NULL,
  scored_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS news_scores_symbol_published_idx
  ON news_scores (symbol, published_at DESC);

CREATE TABLE IF NOT EXISTS signals (
  id UUID PRIMARY KEY,
  mode TEXT NOT NULL CHECK (mode IN ('backtest', 'replay', 'paper', 'live')),
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
  setup TEXT NOT NULL,
  entry_type TEXT NOT NULL CHECK (entry_type IN ('STOP', 'LIMIT')),
  entry NUMERIC(18, 2) NOT NULL,
  stop_loss NUMERIC(18, 2) NOT NULL,
  risk_per_share NUMERIC(18, 2) NOT NULL,
  t1 NUMERIC(18, 2) NOT NULL,
  t2 NUMERIC(18, 2) NOT NULL,
  size_multiplier NUMERIC(4, 2) NOT NULL,
  valid_until TIMESTAMPTZ NOT NULL,
  news_score NUMERIC(4, 3) NOT NULL DEFAULT 0,
  regime TEXT NOT NULL,
  rules JSONB NOT NULL,
  rules_version TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS signals_symbol_created_idx ON signals (symbol, created_at DESC);

CREATE TABLE IF NOT EXISTS risk_decisions (
  signal_id UUID PRIMARY KEY REFERENCES signals (id),
  mode TEXT NOT NULL CHECK (mode IN ('backtest', 'replay', 'paper', 'live')),
  approved BOOLEAN NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity >= 0),
  checks JSONB NOT NULL,
  decided_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
  id UUID PRIMARY KEY,
  mode TEXT NOT NULL CHECK (mode IN ('backtest', 'replay', 'paper', 'live')),
  signal_id UUID NOT NULL REFERENCES signals (id),
  broker_order_id TEXT,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
  kind TEXT NOT NULL CHECK (kind IN ('ENTRY', 'STOP', 'TARGET', 'SQUARE_OFF')),
  order_type TEXT NOT NULL CHECK (order_type IN ('LIMIT', 'MARKET', 'SL', 'SL-M')),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  price NUMERIC(18, 2),
  trigger_price NUMERIC(18, 2),
  status TEXT NOT NULL,
  filled_qty INTEGER NOT NULL DEFAULT 0,
  avg_price NUMERIC(18, 2),
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS orders_signal_kind_idx ON orders (signal_id, kind);
CREATE UNIQUE INDEX IF NOT EXISTS orders_broker_order_idx
  ON orders (mode, broker_order_id) WHERE broker_order_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS positions (
  id UUID PRIMARY KEY,
  mode TEXT NOT NULL CHECK (mode IN ('backtest', 'replay', 'paper', 'live')),
  signal_id UUID NOT NULL REFERENCES signals (id),
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
  state TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  entry_price NUMERIC(18, 2) NOT NULL,
  stop_loss NUMERIC(18, 2) NOT NULL,
  t1 NUMERIC(18, 2) NOT NULL,
  t2 NUMERIC(18, 2) NOT NULL,
  exit_price NUMERIC(18, 2),
  exit_reason TEXT,
  realized_pnl NUMERIC(14, 2) NOT NULL DEFAULT 0,
  opened_at TIMESTAMPTZ NOT NULL,
  closed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS positions_symbol_opened_idx ON positions (symbol, opened_at DESC);

CREATE TABLE IF NOT EXISTS rule_evaluations (
  ts TIMESTAMPTZ NOT NULL,
  id BIGINT GENERATED ALWAYS AS IDENTITY,
  mode TEXT NOT NULL CHECK (mode IN ('backtest', 'replay', 'paper', 'live')),
  symbol TEXT NOT NULL,
  layer SMALLINT NOT NULL CHECK (layer BETWEEN 0 AND 6),
  regime TEXT NOT NULL,
  bias TEXT NOT NULL,
  setup_tried TEXT[] NOT NULL DEFAULT '{}',
  results JSONB NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('SKIPPED', 'SIGNAL')),
  reason TEXT,
  PRIMARY KEY (ts, id)
);
SELECT create_hypertable('rule_evaluations', by_range('ts'), if_not_exists => TRUE);
CREATE INDEX IF NOT EXISTS rule_evaluations_symbol_ts_idx ON rule_evaluations (symbol, ts DESC);
