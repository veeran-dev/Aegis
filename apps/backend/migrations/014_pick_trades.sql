-- Paper trades of the chosen daily picks (docs/picks.md). A separate record:
-- the intraday system's orders and positions tables are not used.
CREATE TABLE IF NOT EXISTS pick_trades (
  trade_date   DATE NOT NULL,
  symbol       TEXT NOT NULL,
  company      TEXT NOT NULL,
  industry     TEXT NOT NULL,
  place        INTEGER NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('INTRADAY', 'SWING')),
  side         TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
  -- As planned the evening before; the prices follow from the real entry.
  planned_quantity INTEGER NOT NULL,
  stop_pct     DOUBLE PRECISION NOT NULL,
  target_pct   DOUBLE PRECISION NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('WAITING', 'OPEN', 'CLOSED', 'SKIPPED')),
  quantity     INTEGER,
  entry_price  DOUBLE PRECISION,
  stop_price   DOUBLE PRECISION,
  target_price DOUBLE PRECISION,
  entered_at   TIMESTAMPTZ,
  -- Last session of the trade: it is closed at the square-off time of this day.
  exit_by      DATE,
  exit_price   DOUBLE PRECISION,
  exited_at    TIMESTAMPTZ,
  exit_reason  TEXT CHECK (exit_reason IN ('TARGET', 'STOP', 'TIME', 'KILL_SWITCH', 'NOT_WATCHED')),
  gross_pnl    NUMERIC(14, 2),
  charges      NUMERIC(14, 2),
  net_pnl      NUMERIC(14, 2),
  last_price   DOUBLE PRECISION,
  last_at      TIMESTAMPTZ,
  -- Day the trade ended or was given up; NULL while waiting or open.
  closed_on    DATE,
  note         TEXT,
  PRIMARY KEY (trade_date, symbol)
);

CREATE INDEX IF NOT EXISTS pick_trades_open ON pick_trades (trade_date)
  WHERE status IN ('WAITING', 'OPEN');
