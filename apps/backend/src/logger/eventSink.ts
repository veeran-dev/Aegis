import type { Pool } from 'pg';
import type { AnyEnvelope } from '../bus/envelope';

/** Durable destination for envelopes. Implementations must be idempotent per `id`. */
export interface EventSink {
  writeBatch(envelopes: readonly AnyEnvelope[]): Promise<void>;
}

/** Local fallback used while the primary sink is unavailable. */
export interface SpillStore {
  append(envelopes: readonly AnyEnvelope[]): Promise<void>;
  readAll(): Promise<AnyEnvelope[]>;
  clear(): Promise<void>;
}

export class PgEventSink implements EventSink {
  constructor(private readonly pool: Pick<Pool, 'query'>) {}

  async writeBatch(envelopes: readonly AnyEnvelope[]): Promise<void> {
    if (envelopes.length === 0) return;
    await this.pool.query(
      `INSERT INTO event_log (ts, event_id, event, mode, source, correlation_id, payload)
       SELECT * FROM unnest(
         $1::timestamptz[], $2::uuid[], $3::text[], $4::text[], $5::text[], $6::text[], $7::jsonb[]
       )
       ON CONFLICT (ts, event_id) DO NOTHING`,
      [
        envelopes.map((e) => e.ts),
        envelopes.map((e) => e.id),
        envelopes.map((e) => e.type),
        envelopes.map((e) => e.mode),
        envelopes.map((e) => e.source),
        envelopes.map((e) => e.correlationId ?? null),
        envelopes.map((e) => JSON.stringify(e.payload)),
      ],
    );
  }
}
