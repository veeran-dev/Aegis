import 'dotenv/config';
import { writeFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { formatIst, istDayStart } from '../src/clock/ist';
import { replayTicks } from '../src/market-data/replay';
import {
  tickEventFromRow,
  type StoredTickRow,
} from '../src/market-data/storedTick';
import type { Candle } from '../src/types/candle';

// Replays one recorded IST day from market_ticks through the live market-data
// pipeline and prints the candles it builds.
//
//   npm run replay -- --instrument NSE:TCS --date 2026-12-17 \
//     [--twice] [--out candles.json] \
//     [--reference-url http://127.0.0.1:3000] [--volume-tolerance 1]
//
// --twice              run twice and require byte-identical output
// --reference-url      compare 5m candles with Kite historical candles served
//                      by the running backend (today's session only)
// --volume-tolerance   allowed volume difference in percent (default 1)

const MINUTE_MS = 60_000;

interface Args {
  instrument: string;
  date: string;
  twice: boolean;
  out?: string;
  referenceUrl?: string;
  volumeTolerancePct: number;
}

function parseArgs(argv: string[]): Args {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith('--')) throw new Error(`Unexpected argument: ${key}`);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) flags.add(key.slice(2));
    else {
      values.set(key.slice(2), next);
      i += 1;
    }
  }
  const instrument = values.get('instrument');
  const date = values.get('date');
  if (!instrument || !date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error(
      'Usage: npm run replay -- --instrument NSE:TCS --date YYYY-MM-DD [--twice] [--out file] [--reference-url url] [--volume-tolerance pct]',
    );
  }
  const tolerance = Number(values.get('volume-tolerance') ?? '1');
  if (!(tolerance >= 0)) throw new Error('--volume-tolerance must be >= 0');
  return {
    instrument,
    date,
    twice: flags.has('twice'),
    out: values.get('out'),
    referenceUrl: values.get('reference-url'),
    volumeTolerancePct: tolerance,
  };
}

async function loadTicks(
  instrument: string,
  date: string,
): Promise<StoredTickRow[]> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is not configured');
  const dayStart = istDayStart(new Date(`${date}T12:00:00.000+05:30`));
  // 09:00 (pre-open, sets the volume baseline) up to the 15:30 close.
  const from = new Date(dayStart.getTime() + 9 * 60 * MINUTE_MS);
  const to = new Date(dayStart.getTime() + (15 * 60 + 30) * MINUTE_MS);
  const dayEnd = new Date(dayStart.getTime() + 24 * 60 * MINUTE_MS);

  const pool = new Pool({ connectionString, max: 1 });
  try {
    const result = await pool.query<StoredTickRow>(
      `SELECT received_at, exchange_timestamp, instrument, instrument_token,
              last_price, market_data
       FROM market_ticks
       WHERE instrument = $1
         AND received_at >= $2 AND received_at < $3
         AND exchange_timestamp >= $4 AND exchange_timestamp < $5
       ORDER BY exchange_timestamp, received_at, id`,
      [instrument, dayStart, dayEnd, from, to],
    );
    return result.rows;
  } finally {
    await pool.end();
  }
}

interface ReferenceCandle {
  start: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

async function compareWithReference(
  candles: Candle[],
  args: Args,
): Promise<number> {
  const url = new URL('/market-data/reference-candles', args.referenceUrl);
  url.searchParams.set('instrument', args.instrument);
  url.searchParams.set('timeframe', '5m');
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`reference request failed: HTTP ${response.status}`);
  }
  const reference = (await response.json()) as ReferenceCandle[];
  const byStart = new Map(reference.map((r) => [Date.parse(r.start), r]));

  let mismatches = 0;
  let compared = 0;
  for (const candle of candles) {
    const ref = byStart.get(candle.start.getTime());
    if (!ref) continue;
    compared += 1;
    const priceDiff = (['open', 'high', 'low', 'close'] as const).filter(
      (field) => Math.abs(candle[field] - ref[field]) > 0.001,
    );
    const volumeDiffPct =
      ref.volume === 0
        ? Number(candle.volume !== 0) * 100
        : (Math.abs(candle.volume - ref.volume) / ref.volume) * 100;
    if (priceDiff.length > 0 || volumeDiffPct > args.volumeTolerancePct) {
      mismatches += 1;
      process.stdout.write(
        `MISMATCH ${formatIst(candle.start).slice(11, 16)} ` +
          `prices[${priceDiff.join(',') || 'ok'}] ` +
          `volume ${candle.volume} vs ${ref.volume} (${volumeDiffPct.toFixed(
            2,
          )}%)\n`,
      );
    }
  }
  process.stdout.write(
    `reference: compared ${compared} candles, ${mismatches} mismatches ` +
      `(price exact, volume within ${args.volumeTolerancePct}%)\n`,
  );
  return mismatches;
}

function printTable(candles: Candle[]): void {
  process.stdout.write(
    'time   open     high     low      close    volume   ticks dirty\n',
  );
  for (const c of candles) {
    process.stdout.write(
      [
        formatIst(c.start).slice(11, 16),
        String(c.open).padEnd(8),
        String(c.high).padEnd(8),
        String(c.low).padEnd(8),
        String(c.close).padEnd(8),
        String(c.volume).padEnd(8),
        String(c.tickCount).padEnd(5),
        c.dirty ? 'yes' : 'no',
      ].join(' ') + '\n',
    );
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const rows = await loadTicks(args.instrument, args.date);
  const events = rows
    .map(tickEventFromRow)
    .filter((event): event is NonNullable<typeof event> => event !== null);
  process.stdout.write(
    `${args.instrument} ${args.date}: ${rows.length} stored ticks, ${events.length} replayable\n`,
  );

  const result = await replayTicks(events, [args.instrument]);
  printTable(result.candles5m);
  process.stdout.write(
    `5m candles: ${result.candles5m.length}, 15m candles: ${result.candles15m.length}\n` +
      `stats: ${JSON.stringify(result.stats)}\n`,
  );

  let exitCode = 0;
  if (args.twice) {
    const again = await replayTicks(events, [args.instrument]);
    const identical = JSON.stringify(again) === JSON.stringify(result);
    process.stdout.write(`deterministic: ${identical ? 'yes' : 'NO'}\n`);
    if (!identical) exitCode = 1;
  }
  if (args.out) {
    await writeFile(args.out, JSON.stringify(result, null, 2), 'utf8');
    process.stdout.write(`wrote ${args.out}\n`);
  }
  if (args.referenceUrl) {
    if ((await compareWithReference(result.candles5m, args)) > 0) exitCode = 1;
  }
  process.exit(exitCode);
}

main().catch((error: unknown) => {
  process.stderr.write(
    `replay failed: ${
      error instanceof Error ? error.message : String(error)
    }\n`,
  );
  process.exit(2);
});
