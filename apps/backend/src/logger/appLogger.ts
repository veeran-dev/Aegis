import pino, { type DestinationStream } from 'pino';
import type { TradingMode } from '../types/core';

export type LogFields = Record<string, unknown>;

export interface AppLogger {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
  /** Adds bindings (e.g. `correlationId`) to every subsequent line. */
  child(bindings: LogFields): AppLogger;
}

export interface AppLoggerOptions {
  level: string;
  mode: TradingMode;
  /** Defaults to stdout; tests pass an in-memory stream. */
  destination?: DestinationStream;
}

const REDACTED_KEYS = [
  'apiKey',
  'apiSecret',
  'accessToken',
  'requestToken',
  'token',
  'password',
  'secret',
  'authorization',
];

class PinoAppLogger implements AppLogger {
  constructor(private readonly logger: pino.Logger) {}

  debug(message: string, fields?: LogFields): void {
    this.logger.debug(fields ?? {}, message);
  }
  info(message: string, fields?: LogFields): void {
    this.logger.info(fields ?? {}, message);
  }
  warn(message: string, fields?: LogFields): void {
    this.logger.warn(fields ?? {}, message);
  }
  error(message: string, fields?: LogFields): void {
    this.logger.error(fields ?? {}, message);
  }
  child(bindings: LogFields): AppLogger {
    return new PinoAppLogger(this.logger.child(bindings));
  }
}

/** Structured JSON logger; every line carries `mode` so paper and live never mix. */
export function createAppLogger(options: AppLoggerOptions): AppLogger {
  const logger = pino(
    {
      level: options.level,
      base: { mode: options.mode },
      redact: {
        paths: REDACTED_KEYS.flatMap((key) => [key, `*.${key}`]),
        censor: '[redacted]',
      },
    },
    options.destination,
  );
  return new PinoAppLogger(logger);
}
