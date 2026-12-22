import pino, { type DestinationStream } from 'pino';
import { join } from 'node:path';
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
  /**
   * Also append every line (NDJSON) to this file; its directory is created.
   * Lines go to both `destination` (or stdout) and the file.
   */
  filePath?: string;
  /** Further sinks that receive every line (e.g. the simulator's UI stream). */
  extraDestinations?: readonly DestinationStream[];
  /**
   * Minimum level for the console (`destination`) when it should be quieter
   * than the file; defaults to `level`.
   */
  consoleLevel?: string;
  /** Extra fields on every line (e.g. the simulator's clock time). */
  mixin?: () => LogFields;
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
  const level = options.level as pino.Level;
  const streams: Array<{ stream: DestinationStream; level: pino.Level }> = [
    {
      stream: options.destination ?? pino.destination({ dest: 1, sync: true }),
      level: (options.consoleLevel ?? options.level) as pino.Level,
    },
    ...(options.filePath
      ? [
          {
            stream: pino.destination({
              dest: options.filePath,
              mkdir: true,
              sync: true,
            }),
            level,
          },
        ]
      : []),
    ...(options.extraDestinations ?? []).map((stream) => ({ stream, level })),
  ];
  const destination =
    streams.length === 1 && options.consoleLevel === undefined
      ? streams[0].stream
      : pino.multistream(streams);
  const logger = pino(
    {
      level: options.level,
      ...(options.mixin ? { mixin: options.mixin } : {}),
      base: { mode: options.mode },
      redact: {
        paths: REDACTED_KEYS.flatMap((key) => [key, `*.${key}`]),
        censor: '[redacted]',
      },
    },
    destination,
  );
  return new PinoAppLogger(logger);
}

/** Daily log file path: `<dir>/<prefix>-YYYY-MM-DD.log` (IST date passed in). */
export function dailyLogPath(
  dir: string,
  prefix: string,
  istDate: string,
): string {
  return join(dir, `${prefix}-${istDate}.log`);
}
