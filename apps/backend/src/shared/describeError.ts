const MAX_LENGTH = 300;

/**
 * Human-readable reason for any thrown value. Kite client errors are plain
 * objects (`{ error_type, message }`, sometimes nested or without a message),
 * which `String(error)` turns into "[object Object]".
 */
export function describeError(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  if (typeof error === 'string') return error;
  if (typeof error === 'object' && error !== null) {
    const record = error as Record<string, unknown>;
    const message =
      typeof record.message === 'string' ? record.message : undefined;
    const type =
      typeof record.error_type === 'string' ? record.error_type : undefined;
    if (message) return type ? `${type}: ${message}` : message;
    try {
      const json = JSON.stringify(error);
      if (json && json !== '{}') return json.slice(0, MAX_LENGTH);
    } catch {
      // Circular structures fall through.
    }
    const name = (error as { constructor?: { name?: string } }).constructor
      ?.name;
    return name && name !== 'Object' ? name : 'unknown error object';
  }
  return String(error);
}
