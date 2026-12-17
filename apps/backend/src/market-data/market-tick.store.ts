import { Injectable, Logger } from '@nestjs/common';
import { Pool } from 'pg';
import { StreamEvent } from './kite-stream.service';

type Tick = Extract<StreamEvent, { type: 'tick' }>;

export interface CandleRow {
  start: Date;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
  volume_complete: boolean;
  tick_count: string;
}

@Injectable()
export class MarketTickStore {
  private readonly logger = new Logger(MarketTickStore.name);
  private pool?: Pool;

  async ensureReady(): Promise<void> {
    if (this.pool) return;
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error('DATABASE_URL is not configured');

    const pool = new Pool({
      connectionString,
      max: 2,
      connectionTimeoutMillis: 10_000,
      query_timeout: 10_000,
    });
    pool.on('error', () =>
      this.logger.error('Database pool connection failed'),
    );
    try {
      await pool.query(
        'SELECT received_at, exchange_timestamp, instrument, instrument_token, last_price, market_data FROM market_ticks LIMIT 0',
      );
      this.pool = pool;
    } catch (error) {
      await pool.end();
      throw error;
    }
  }

  async save(tick: Tick): Promise<void> {
    if (!this.pool) throw new Error('Market tick store is not ready');
    await this.pool.query(
      `INSERT INTO market_ticks
        (received_at, exchange_timestamp, instrument, instrument_token, last_price, market_data)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        tick.receivedAt,
        tick.exchangeTimestamp,
        tick.instrument,
        tick.instrumentToken,
        tick.lastPrice,
        JSON.stringify({
          mode: tick.mode,
          tradable: tick.tradable,
          quote: tick.quote,
          lastTradeTimestamp: tick.lastTradeTimestamp,
          openInterest: tick.openInterest,
          depth: tick.depth,
        }),
      ],
    );
  }

  async candlesForToday(instrument: string): Promise<CandleRow[]> {
    await this.ensureReady();
    if (!this.pool) throw new Error('Market tick store is not ready');
    const result = await this.pool.query<CandleRow>(
      `WITH session AS (
         SELECT date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AS day
       ), ticks AS (
         SELECT exchange_timestamp, received_at, id, last_price,
           CASE WHEN jsonb_typeof(market_data #> '{quote,volumeTraded}') = 'number'
             THEN (market_data #>> '{quote,volumeTraded}')::bigint END AS cumulative_volume,
           CASE WHEN jsonb_typeof(market_data #> '{quote,ohlc,open}') = 'number'
             THEN NULLIF((market_data #>> '{quote,ohlc,open}')::numeric, 0) END AS day_open,
           CASE WHEN jsonb_typeof(market_data #> '{quote,ohlc,high}') = 'number'
             THEN NULLIF((market_data #>> '{quote,ohlc,high}')::numeric, 0) END AS day_high,
           CASE WHEN jsonb_typeof(market_data #> '{quote,ohlc,low}') = 'number'
             THEN NULLIF((market_data #>> '{quote,ohlc,low}')::numeric, 0) END AS day_low
         FROM market_ticks, session
         WHERE instrument = $1
           AND received_at >= (day AT TIME ZONE 'Asia/Kolkata')
           AND received_at < ((day + interval '1 day') AT TIME ZONE 'Asia/Kolkata')
           AND exchange_timestamp >= (day AT TIME ZONE 'Asia/Kolkata')
           AND exchange_timestamp < ((day + interval '15 hours 30 minutes') AT TIME ZONE 'Asia/Kolkata')
       ), sequenced AS (
         SELECT *,
           max(cumulative_volume) OVER prior AS previous_volume,
           max(day_high) OVER prior AS previous_day_high,
           min(day_low) OVER prior AS previous_day_low
         FROM ticks
         WINDOW prior AS (ORDER BY exchange_timestamp, received_at, id
           ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING)
       ), session_ticks AS (
         SELECT sequenced.*,
           date_bin('5 minutes', exchange_timestamp, '2000-01-01 03:45:00+00'::timestamptz) AS bucket,
           (day + interval '9 hours 15 minutes') AT TIME ZONE 'Asia/Kolkata' AS session_open
         FROM sequenced, session
         WHERE exchange_timestamp >= ((day + interval '9 hours 15 minutes') AT TIME ZONE 'Asia/Kolkata')
       ), prices AS (
         SELECT *,
           first_value(last_price) OVER candle AS first_price,
           last_value(last_price) OVER candle AS closing,
           first_value(day_open) OVER candle AS exchange_open
         FROM session_ticks
         WINDOW candle AS (PARTITION BY bucket ORDER BY exchange_timestamp, received_at, id
           ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)
       )
       SELECT bucket AS start,
         CASE WHEN bucket = session_open AND exchange_open IS NOT NULL
           THEN exchange_open ELSE first_price END AS open,
         GREATEST(max(last_price),
           max(CASE WHEN day_high > previous_day_high THEN day_high END)) AS high,
         LEAST(min(last_price),
           min(CASE WHEN day_low < previous_day_low THEN day_low END)) AS low,
         closing AS close,
         sum(CASE WHEN previous_volume IS NOT NULL
           THEN GREATEST(cumulative_volume - previous_volume, 0) ELSE 0 END) AS volume,
         bool_and(cumulative_volume IS NOT NULL AND previous_volume IS NOT NULL
           AND cumulative_volume >= previous_volume) AS volume_complete,
         count(*) AS tick_count
       FROM prices
       GROUP BY bucket, session_open, first_price, exchange_open, closing
       ORDER BY bucket`,
      [instrument],
    );
    return result.rows;
  }

  async close(): Promise<void> {
    if (this.pool) {
      await this.pool.end();
      this.pool = undefined;
    }
  }
}
