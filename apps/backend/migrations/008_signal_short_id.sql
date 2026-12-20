ALTER TABLE signals ADD COLUMN IF NOT EXISTS short_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS signals_mode_short_id_idx
  ON signals (mode, short_id) WHERE short_id IS NOT NULL;
