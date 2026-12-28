import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { RealClock } from '../src/clock/realClock';
import { loadTradingEnv } from '../src/config/env';
import { picksConfig } from '../src/config/picks';
import { buildPriceBook } from '../src/picks/prices';
import { swingPrices } from '../src/picks/sources';
import { PICK_KINDS } from '../src/picks/types';
import { parseIndexList } from '../src/picks/universe';
import {
  summarizeWalk,
  walkForward,
  type PastPick,
} from '../src/picks/walkForward';
import { addDays, sessionsBetween } from '../src/swing/calendar';
import { istDate } from '../src/clock/ist';
import { NseSwingSource } from '../src/swing/nseSource';
import { PgSwingStore } from '../src/swing/pgStore';

// Makes the list of every past day with the prices of that evening only and
// shows how it did. News, fundamentals and the AI are not part of this test.
//
//   npm run picks:test
//   npm run picks:test -- --from 2022-01

const LOCK = 7_140_012;
const print = (text = ''): void => void process.stdout.write(`${text}\n`);

function fromArg(argv: string[]): string {
  if (argv.length === 0) return picksConfig.test.defaultFrom;
  const [flag, value] = argv;
  if (
    flag !== '--from' ||
    argv.length !== 2 ||
    !/^\d{4}-(0[1-9]|1[0-2])$/.test(value)
  ) {
    throw new Error('usage: npm run picks:test -- [--from YYYY-MM]');
  }
  if (value < picksConfig.test.earliestFrom) {
    throw new Error(`The earliest month is ${picksConfig.test.earliestFrom}`);
  }
  return value;
}

function row(label: string, picks: readonly PastPick[], block: number): string {
  if (picks.length === 0) return `${label.padEnd(20)} no picks`;
  const s = summarizeWalk(picks, block);
  const cell = (value: string) => value.padStart(9);
  const share = (value: number) => cell(`${(value * 100).toFixed(0)}%`);
  return [
    label.padEnd(20),
    cell(String(s.picks)),
    share(s.winRate),
    share(s.targetRate),
    share(s.promisedRate),
    cell(`${s.meanNetPct.toFixed(2)}%`),
    cell(s.t.toFixed(1)),
    cell(`${s.overPoolPct.toFixed(2)}%`),
    cell(s.overPoolT.toFixed(1)),
  ].join('');
}

async function main(): Promise<void> {
  const from = `${fromArg(process.argv.slice(2))}-01`;
  const clock = new RealClock();
  const pool = new Pool({
    connectionString: loadTradingEnv().databaseUrl,
    max: 6,
  });
  const lock = await pool.connect();
  try {
    const { rows } = await lock.query<{ ok: boolean }>(
      'SELECT pg_try_advisory_lock($1) AS ok',
      [LOCK],
    );
    if (!rows[0].ok) throw new Error('A swing or picks command is running');
    // NSE's files are complete from 2020 on; the first test months learn from less.
    const wanted =
      sessionsBetween(from, istDate(clock.now())).length +
      picksConfig.historySessions;
    const available = sessionsBetween(
      '2020-01-01',
      addDays(istDate(clock.now()), -1),
    ).length;
    const sessions = Math.min(wanted, available);
    const prices = swingPrices({
      clock,
      source: new NseSwingSource(),
      store: new PgSwingStore(pool, undefined),
      sessions,
      progress: print,
    });
    const newest = await prices.download();
    const { days, etfs } = await prices.history(newest, sessions);
    const book = buildPriceBook(
      days,
      await prices.actions(days[0].date, newest),
      await prices.renames(),
      etfs,
      new Map(
        parseIndexList(
          readFileSync(resolve('data-ref/ind_nifty500list.csv'), 'utf8'),
        ).map((c) => [c.symbol, c.industry]),
      ),
    );
    const heads = [
      'picks',
      'wins',
      'target',
      'promised',
      'net',
      't',
      'vs pool',
      't',
    ].map((h) => h.padStart(9));
    for (const kind of PICK_KINDS) {
      const { picks } = walkForward(book, kind, from, picksConfig.test.perDay);
      const block =
        picksConfig[kind === 'SWING' ? 'swing' : 'intraday'].sessions;
      const top = picks.filter((p) => p.place <= picksConfig.test.best);
      print(`\n${kind.padEnd(20)}${heads.join('')}`);
      print(row(`best ${picksConfig.test.best} a day`, top, block));
      print(row(`all ${picksConfig.test.perDay} a day`, picks, block));
      for (const year of new Set(top.map((p) => p.date.slice(0, 4)))) {
        print(
          row(
            `  best in ${year}`,
            top.filter((p) => p.date.startsWith(year)),
            block,
          ),
        );
      }
    }
    print(`
target    reached the target before the stop
promised  how often the list said it would
net       average result of a pick after costs, percent of the money used
vs pool   better than the average stock traded the same way on the same days
t         above about 2.5 is unlikely to be luck, below that it may be`);
  } finally {
    lock.release(true);
    await pool.end();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    `picks:test failed: ${
      error instanceof Error ? error.message : String(error)
    }\n`,
  );
  process.exit(1);
});
