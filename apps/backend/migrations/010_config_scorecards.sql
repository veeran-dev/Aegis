-- Nightly replay of each recorded day once per rule configuration (configs/*.json).
-- One row per day and configuration; replays never touch trading tables.
CREATE TABLE IF NOT EXISTS config_scorecards (
  trade_date  DATE NOT NULL,
  config      TEXT NOT NULL,
  rules       JSONB NOT NULL,
  totals      JSONB NOT NULL,
  trades      JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (trade_date, config)
);
