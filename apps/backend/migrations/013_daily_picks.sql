-- Daily picks (docs/picks.md): the list made each evening and how it did.
-- Written by `npm run picks` alone; no trading code reads these tables.
CREATE TABLE IF NOT EXISTS daily_pick_runs (
  trade_date  DATE PRIMARY KEY,
  -- Last session whose prices were used.
  signal_date DATE NOT NULL,
  market      JSONB NOT NULL,
  budget      NUMERIC(14, 2) NOT NULL,
  pool_size   INTEGER NOT NULL,
  -- What each kind of pick did in the sessions the model learned from.
  models      JSONB NOT NULL,
  notes       TEXT[] NOT NULL DEFAULT '{}',
  settings    JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS daily_picks (
  trade_date      DATE NOT NULL REFERENCES daily_pick_runs (trade_date) ON DELETE CASCADE,
  symbol          TEXT NOT NULL,
  place           INTEGER NOT NULL,
  company         TEXT NOT NULL,
  industry        TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('INTRADAY', 'SWING')),
  side            TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
  choice          TEXT NOT NULL CHECK (choice IN ('PICK', 'RESERVE', 'REJECTED')),
  choice_reason   TEXT,
  close           DOUBLE PRECISION NOT NULL,
  target_price    DOUBLE PRECISION NOT NULL,
  likely_price    DOUBLE PRECISION NOT NULL,
  stop_price      DOUBLE PRECISION NOT NULL,
  target_pct      DOUBLE PRECISION NOT NULL,
  likely_pct      DOUBLE PRECISION NOT NULL,
  stop_pct        DOUBLE PRECISION NOT NULL,
  predicted_pct   DOUBLE PRECISION NOT NULL,
  predicted_net_pct DOUBLE PRECISION NOT NULL,
  -- How often similar past picks reached the target before the stop, 0 to 1.
  target_rate     DOUBLE PRECISION NOT NULL,
  quantity        INTEGER NOT NULL,
  profit_at_target NUMERIC(14, 2) NOT NULL,
  profit_at_likely NUMERIC(14, 2) NOT NULL,
  loss_at_stop    NUMERIC(14, 2) NOT NULL,
  reason          TEXT NOT NULL,
  news            JSONB NOT NULL,
  fundamentals    JSONB,
  ai              JSONB,
  -- Everything the model said about this stock.
  detail          JSONB NOT NULL,
  -- Filled in later from NSE's daily prices.
  outcome         TEXT CHECK (outcome IN ('TARGET', 'STOP', 'TIME')),
  exit_date       DATE,
  entry_price     DOUBLE PRECISION,
  move_pct        DOUBLE PRECISION,
  net_pct         DOUBLE PRECISION,
  best_pct        DOUBLE PRECISION,
  PRIMARY KEY (trade_date, symbol)
);

CREATE INDEX IF NOT EXISTS daily_picks_open ON daily_picks (trade_date)
  WHERE outcome IS NULL;
