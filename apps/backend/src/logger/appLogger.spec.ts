import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { createAppLogger, dailyLogPath } from './appLogger';

function memory() {
  const lines: Record<string, unknown>[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      for (const raw of chunk.toString().split('\n')) {
        if (raw.trim()) lines.push(JSON.parse(raw) as Record<string, unknown>);
      }
      done();
    },
  });
  return { lines, stream };
}

describe('createAppLogger', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'applogger-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('writes to the console and to a file, creating its directory', () => {
    const console = memory();
    const file = join(dir, 'nested', 'trading.log');
    const logger = createAppLogger({
      level: 'info',
      mode: 'paper',
      destination: console.stream,
      filePath: file,
    });
    logger.info('Risk approved', { symbol: 'NSE:TCS', apiKey: 'secret' });
    logger.debug('not shown');

    const written = readFileSync(file, 'utf8').trim().split('\n');
    expect(written).toHaveLength(1);
    const line = JSON.parse(written[0]) as Record<string, unknown>;
    expect(line).toMatchObject({
      msg: 'Risk approved',
      symbol: 'NSE:TCS',
      mode: 'paper',
    });
    expect(line.apiKey).toBe('[redacted]');
  });

  it('keeps the console quieter than the file with consoleLevel', async () => {
    const console = memory();
    const extra = memory();
    const logger = createAppLogger({
      level: 'debug',
      consoleLevel: 'warn',
      mode: 'replay',
      destination: console.stream,
      extraDestinations: [extra.stream],
      mixin: () => ({ simTime: '2026-12-17T10:00:00.000+05:30' }),
    });
    logger.debug('flow');
    logger.warn('alert');
    await new Promise((done) => setImmediate(done));
    expect(console.lines.map((l) => l.msg)).toEqual(['alert']);
    expect(extra.lines.map((l) => l.msg)).toEqual(['flow', 'alert']);
    expect(extra.lines[0].simTime).toBe('2026-12-17T10:00:00.000+05:30');
  });

  it('names the daily file', () => {
    expect(dailyLogPath('logs', 'trading', '2026-12-22')).toBe(
      join('logs', 'trading-2026-12-22.log'),
    );
  });
});
