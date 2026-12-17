CREATE TABLE IF NOT EXISTS fundamental_reports (
  identifier TEXT PRIMARY KEY,
  generated_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  report JSONB NOT NULL
);
