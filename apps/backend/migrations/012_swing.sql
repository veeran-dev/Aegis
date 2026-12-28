-- Monthly swing rule, paper only (docs/swing.md). These tables are used by
-- `npm run swing` alone; the intraday system never reads or writes them.
CREATE TABLE IF NOT EXISTS swing_sessions (
  trade_date DATE PRIMARY KEY,
  -- FALSE: NSE was closed on a day the holiday list calls open.
  traded     BOOLEAN NOT NULL,
  etfs       TEXT[] NOT NULL DEFAULT '{}',
  loaded_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- NSE's daily prices as published, not adjusted for splits.
CREATE TABLE IF NOT EXISTS swing_prices (
  trade_date DATE NOT NULL REFERENCES swing_sessions (trade_date) ON DELETE CASCADE,
  symbol     TEXT NOT NULL,
  open       DOUBLE PRECISION NOT NULL,
  high       DOUBLE PRECISION NOT NULL,
  low        DOUBLE PRECISION NOT NULL,
  close      DOUBLE PRECISION NOT NULL,
  turnover   DOUBLE PRECISION NOT NULL,
  PRIMARY KEY (trade_date, symbol)
);

CREATE TABLE IF NOT EXISTS swing_actions (
  symbol  TEXT NOT NULL,
  ex_date DATE NOT NULL,
  purpose TEXT NOT NULL,
  PRIMARY KEY (symbol, ex_date, purpose)
);

-- One row per monthly ranking, with everything the decision used.
CREATE TABLE IF NOT EXISTS swing_lists (
  signal_date DATE PRIMARY KEY,
  market      JSONB NOT NULL,
  shares      JSONB NOT NULL,
  plan        JSONB NOT NULL,
  settings    JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The paper account after each session. The newest row is the current state.
CREATE TABLE IF NOT EXISTS swing_days (
  trade_date   DATE PRIMARY KEY,
  equity       NUMERIC(14, 2) NOT NULL,
  cash         NUMERIC(14, 2) NOT NULL,
  market_close DOUBLE PRECISION,
  state        JSONB NOT NULL,
  notes        TEXT[] NOT NULL DEFAULT '{}',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS swing_trades (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  symbol      TEXT NOT NULL,
  quantity    INTEGER NOT NULL CHECK (quantity >= 0),
  entry_date  DATE NOT NULL,
  entry_price NUMERIC(18, 2) NOT NULL,
  exit_date   DATE NOT NULL,
  exit_price  NUMERIC(18, 2) NOT NULL,
  reason      TEXT NOT NULL CHECK (reason IN ('RANK', 'WEAK_MARKET', 'STOP')),
  charges     NUMERIC(14, 2) NOT NULL,
  net_pnl     NUMERIC(14, 2) NOT NULL,
  UNIQUE (symbol, entry_date, exit_date)
);
