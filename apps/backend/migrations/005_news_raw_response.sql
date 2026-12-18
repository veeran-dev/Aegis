-- Raw model output kept for audit of every news score.
ALTER TABLE news_scores ADD COLUMN IF NOT EXISTS raw_response TEXT;
