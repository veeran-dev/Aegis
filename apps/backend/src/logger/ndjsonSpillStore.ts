import { appendFile, mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { AnyEnvelope } from '../bus/envelope';
import type { SpillStore } from './eventSink';

const SPILL_FILE = 'event-spill.ndjson';

/** Newline-delimited JSON file used when the database is unreachable. */
export class NdjsonSpillStore implements SpillStore {
  private readonly file: string;

  constructor(private readonly dir: string) {
    this.file = join(dir, SPILL_FILE);
  }

  async append(envelopes: readonly AnyEnvelope[]): Promise<void> {
    if (envelopes.length === 0) return;
    await mkdir(this.dir, { recursive: true });
    const lines = envelopes.map((e) => JSON.stringify(e)).join('\n');
    await appendFile(this.file, `${lines}\n`, 'utf8');
  }

  async readAll(): Promise<AnyEnvelope[]> {
    let content: string;
    try {
      content = await readFile(this.file, 'utf8');
    } catch (error) {
      if (isNotFound(error)) return [];
      throw error;
    }
    return content
      .split('\n')
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as AnyEnvelope);
  }

  async clear(): Promise<void> {
    await rm(this.file, { force: true });
  }
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'ENOENT'
  );
}
