-- News of the daily picks' paper trades, and what the news rule did or would
-- have done (docs/picks.md).
ALTER TABLE pick_trades ADD COLUMN IF NOT EXISTS news JSONB NOT NULL DEFAULT '[]';
ALTER TABLE pick_trades ADD COLUMN IF NOT EXISTS news_rule JSONB;
ALTER TABLE pick_trades DROP CONSTRAINT IF EXISTS pick_trades_exit_reason_check;
ALTER TABLE pick_trades ADD CONSTRAINT pick_trades_exit_reason_check
  CHECK (exit_reason IN ('TARGET', 'STOP', 'TIME', 'KILL_SWITCH', 'NOT_WATCHED', 'NEWS'));
