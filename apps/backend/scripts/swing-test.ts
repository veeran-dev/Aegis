import 'dotenv/config';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { Pool } from 'pg';
import { formatIst } from '../src/clock/ist';
import { RealClock } from '../src/clock/realClock';
import { loadSwingEnv } from '../src/config/env';
import { swingConfig } from '../src/config/swing';
import { swingRiskConfig } from '../src/config/swingRisk';
import {
  BacktestStore,
  byPeriod,
  resultRows,
  sourceForTest,
  summarize,
  testSettings,
} from '../src/swing/backtest';
import { NseSwingSource } from '../src/swing/nseSource';
import { PgSwingStore } from '../src/swing/pgStore';
import {
  formatDays,
  formatDecision,
  formatList,
  formatPeriods,
  formatResultRows,
  formatSummary,
} from '../src/swing/report';
import { SwingService } from '../src/swing/service';

// Runs the monthly swing rule over past months, with the code and limits of
// the paper account (docs/swing.md). Prices already in the database are used
// and only older missing days are downloaded. The paper account, the monthly
// lists and intraday are not touched. SWING_MODE can be on or off.
//
//   npm run swing:test
//   npm run swing:test -- --from 2023-01 --to 2024-12
//   npm run swing:test -- --lists          also print the 20 best of each month
//   npm run swing:test -- --keep-buying    ignore the pause after a large fall

/** Same lock as `npm run swing`: both may save prices. */
const LOCK = 7_140_012;
const USAGE =
  'usage: npm run swing:test -- [--from YYYY-MM] [--to YYYY-MM] [--lists] [--keep-buying]';

function parseArgs(argv: string[]) {
  const args = {
    from: swingConfig.test.defaultFrom as string,
    to: '9999-12',
    lists: false,
    keepBuying: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--lists') args.lists = true;
    else if (argv[i] === '--keep-buying') args.keepBuying = true;
    else if (argv[i] === '--from' || argv[i] === '--to') {
      const value = argv[i + 1] ?? '';
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) throw new Error(USAGE);
      args[argv[i] === '--from' ? 'from' : 'to'] = value;
      i += 1;
    } else throw new Error(USAGE);
  }
  if (args.to < args.from) throw new Error('--to is before --from');
  return args;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const cfg = testSettings(args.from);
  const risk = args.keepBuying
    ? { ...swingRiskConfig, pauseBuyingDrawdownPct: 1 }
    : swingRiskConfig;
  const clock = new RealClock();
  const file = resolve(
    swingConfig.test.logDir,
    `swing-test_${formatIst(clock.now())
      .slice(0, 19)
      .replace(/[T:]/g, '-')}.log`,
  );
  mkdirSync(dirname(file), { recursive: true });
  const print = (text = ''): void => {
    process.stdout.write(`${text}\n`);
    appendFileSync(file, `${text}\n`);
  };

  const pool = new Pool({
    connectionString: loadSwingEnv().databaseUrl,
    max: 6,
  });
  const lock = await pool.connect();
  try {
    const { rows } = await lock.query<{ ok: boolean }>(
      'SELECT pg_try_advisory_lock($1) AS ok',
      [LOCK],
    );
    if (!rows[0].ok) throw new Error('Another swing command is still running');
    const store = new BacktestStore(new PgSwingStore(pool, undefined));
    const service = new SwingService({
      clock,
      source: sourceForTest(new NseSwingSource()),
      store,
      settings: { cfg, risk },
      progress: print,
    });

    print(
      `Swing test from ${args.from}. A test only: the paper account is not touched.`,
    );
    print('Checking which NSE prices are already saved...');
    const newest = await service.download();
    if (newest <= cfg.startDate) throw new Error('No prices for these months');
    const last = `${args.to}-31` < newest ? `${args.to}-31` : newest;
    print(`Prices are complete up to ${newest}. Running...\n`);

    await service.catchUp(last);
    const { records } = store;
    if (records.length < 2) throw new Error('No days in these months');
    for (const record of records) {
      const day = formatDays([{ ...record, list: undefined }]);
      if (day) print(day);
      if (!record.list) continue;
      print(`\n${formatDecision(record, swingConfig.test.surveillanceFrom)}`);
      if (args.lists) print(`\n${formatList(record.list, cfg)}\n`);
    }

    print(`\n${formatPeriods('Month', byPeriod(records, 7))}`);
    print(`\n${formatPeriods('Year', byPeriod(records, 4))}`);
    print(`\n${formatSummary(summarize(records))}`);
    print(`\n${formatResultRows(resultRows(records, { risk }))}`);
    print(`
signals   shares that ranked high enough for a free place at a month end
approved  signals left after the ASM/GSM and share price checks
trades    shares really bought, including those still held
net R     1R is the loss at the emergency stop, ${
      risk.emergencyStopPct * 100
    }% of the buying value
max DD    largest fall of the whole account, at daily closing prices
Shares still held are valued at the last close, before selling charges.
NIFTYBEES is the same money held over the same days, without charges.`);
    process.stdout.write(`\nThis log is saved in ${file}\n`);
  } finally {
    lock.release(true);
    await pool.end();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    `swing:test failed: ${
      error instanceof Error ? error.message : String(error)
    }\n`,
  );
  process.exit(1);
});
