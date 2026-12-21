-- Daily stock selection by the scanner (one row per stock, latest stage wins).
CREATE TABLE IF NOT EXISTS watchlist (
  trade_date        DATE NOT NULL,
  mode              TEXT NOT NULL,
  symbol            TEXT NOT NULL,
  stage             TEXT NOT NULL,
  selected          BOOLEAN NOT NULL,
  rank              INT,
  score             NUMERIC(8, 4) NOT NULL,
  prev_close        NUMERIC(12, 2),
  rel_volume        NUMERIC(10, 4),
  avg_range_pct     NUMERIC(8, 4),
  gap_pct           NUMERIC(8, 4),
  imbalance         NUMERIC(8, 4),
  news_score        NUMERIC(6, 3) NOT NULL,
  sector            TEXT,
  fundamental_tier  TEXT NOT NULL,
  excluded_reason   TEXT,
  skipped_reason    TEXT,
  decided_at        TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (trade_date, mode, symbol)
);
