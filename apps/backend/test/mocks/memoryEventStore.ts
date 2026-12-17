import type { AppLogger, LogFields } from '../../src/logger/appLogger';
import type { AnyEnvelope } from '../../src/bus/envelope';
import type { EventSink, SpillStore } from '../../src/logger/eventSink';

export interface LoggedLine {
  level: 'debug' | 'info' | 'warn' | 'error';
  message: string;
  fields?: LogFields;
}

export class RecordingLogger implements AppLogger {
  readonly lines: LoggedLine[] = [];

  constructor(private readonly bindings: LogFields = {}) {}

  debug(message: string, fields?: LogFields): void {
    this.push('debug', message, fields);
  }
  info(message: string, fields?: LogFields): void {
    this.push('info', message, fields);
  }
  warn(message: string, fields?: LogFields): void {
    this.push('warn', message, fields);
  }
  error(message: string, fields?: LogFields): void {
    this.push('error', message, fields);
  }
  child(bindings: LogFields): AppLogger {
    return new RecordingLogger({ ...this.bindings, ...bindings });
  }

  private push(
    level: LoggedLine['level'],
    message: string,
    fields?: LogFields,
  ) {
    this.lines.push({
      level,
      message,
      fields: { ...this.bindings, ...fields },
    });
  }
}

/** In-memory sink that can be switched off to simulate a database outage. */
export class MemoryEventSink implements EventSink {
  readonly stored = new Map<string, AnyEnvelope>();
  available = true;

  async writeBatch(envelopes: readonly AnyEnvelope[]): Promise<void> {
    if (!this.available) throw new Error('database unavailable');
    for (const envelope of envelopes) this.stored.set(envelope.id, envelope);
  }
}

export class MemorySpillStore implements SpillStore {
  items: AnyEnvelope[] = [];
  failing = false;

  async append(envelopes: readonly AnyEnvelope[]): Promise<void> {
    if (this.failing) throw new Error('disk full');
    this.items.push(...envelopes);
  }
  async readAll(): Promise<AnyEnvelope[]> {
    return [...this.items];
  }
  async clear(): Promise<void> {
    this.items = [];
  }
}
