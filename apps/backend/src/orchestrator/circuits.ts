import type { AppLogger } from '../logger/appLogger';

export interface CircuitLimits {
  upper: number;
  lower: number;
}

/** Where circuit limits come from (the Kite quote API in production). */
export interface CircuitSource {
  circuitLimits(
    symbols: readonly string[],
  ): Promise<Record<string, CircuitLimits>>;
}

export interface CircuitSink {
  setCircuits(symbol: string, upper: number, lower: number): void;
}

const valid = (limits: CircuitLimits | undefined): limits is CircuitLimits =>
  limits !== undefined &&
  Number.isFinite(limits.upper) &&
  Number.isFinite(limits.lower) &&
  limits.lower > 0 &&
  limits.upper > limits.lower;

/**
 * Loads circuit limits into the risk quote cache. A symbol without valid
 * limits is left unset, so the risk circuit check keeps rejecting it.
 * Returns the symbols that were loaded.
 */
export async function loadCircuits(
  source: CircuitSource,
  sink: CircuitSink,
  symbols: readonly string[],
  logger: AppLogger,
): Promise<string[]> {
  const loaded: string[] = [];
  try {
    const limits = await source.circuitLimits(symbols);
    for (const symbol of symbols) {
      const entry = limits[symbol];
      if (valid(entry)) {
        sink.setCircuits(symbol, entry.upper, entry.lower);
        loaded.push(symbol);
      } else {
        logger.warn('No valid circuit limits; the symbol will be rejected', {
          symbol,
        });
      }
    }
  } catch (error) {
    logger.error('Circuit limits could not be loaded', {
      reason: error instanceof Error ? error.message : String(error),
    });
  }
  return loaded;
}
