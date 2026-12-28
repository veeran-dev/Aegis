import 'dotenv/config';
import { Pool } from 'pg';
import { formatIst } from '../src/clock/ist';
import { instrumentConfig } from '../src/config/instruments';
import { simulatorConfig } from '../src/config/simulator';
import { downloadCandles } from '../src/simulator/candleDownload';
import { CandleStore, missingRanges } from '../src/simulator/candleStore';
import { instrumentTokens, login } from './kiteLogin';

// Downloads months of 1-minute and daily candles from Kite into the table
// sim_candles, which only the simulator reads. Each stock is saved as soon as
// it is complete, so the download can be stopped and run again: it goes on
// with what is missing. Stop Aegis first (a second Kite login ends the first
// one, and the login page needs the same port).
//
//   npm run migrate                                     once, creates the table
//   npm run history:download                            20 stocks and Nifty, 6 months
//   npm run history:download -- --months 3 --symbol NSE:TCS [--symbol ...]

const DAY_MS = 86_400_000;
/** Earlier sessions the first replayed day needs, in calendar days. */
const WARM_UP_DAYS = 21;
const USAGE =
  'usage: npm run history:download -- [--months 6] [--symbol NSE:TCS ...]';

function parseArgs(argv: string[]): { symbols: string[]; months: number } {
  const symbols: string[] = [];
  let months: number = simulatorConfig.history.months;
  for (let i = 0; i < argv.length; i += 2) {
    const value = argv[i + 1] ?? '';
    if (argv[i] === '--symbol' && /^NSE:[A-Z0-9&._-]+$/.test(value)) {
      symbols.push(value);
    } else if (argv[i] === '--months' && /^([1-9]|1\d|2[0-4])$/.test(value)) {
      months = Number(value);
    } else throw new Error(USAGE);
  }
  return { symbols, months };
}

async function main(): Promise<void> {
  const { symbols: asked, months } = parseArgs(process.argv.slice(2));
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is not configured');

  // Today counts only once its session is over.
  const now = new Date();
  const over = formatIst(now).slice(11, 16) >= '15:30';
  const to = formatIst(over ? now : new Date(now.getTime() - DAY_MS)).slice(
    0,
    10,
  );
  const start = new Date(Date.parse(to));
  start.setUTCMonth(start.getUTCMonth() - months);
  const from = new Date(start.getTime() - WARM_UP_DAYS * DAY_MS)
    .toISOString()
    .slice(0, 10);

  const pool = new Pool({ connectionString, max: 1 });
  try {
    const store = new CandleStore(pool);
    const stored = await store.stored();
    const symbols = [
      ...new Set([
        instrumentConfig.indexSymbol,
        ...(asked.length > 0 ? asked : simulatorConfig.history.stocks),
      ]),
    ];
    process.stdout.write(
      `${symbols.length - 1} stocks and Nifty, ${from} to ${to}\n`,
    );
    const client = await login();
    const known = await instrumentTokens(client);
    const skipped: string[] = [];
    for (const [i, symbol] of symbols.entries()) {
      const place = `${String(i + 1).padStart(2)}/${
        symbols.length
      } ${symbol.padEnd(16)}`;
      const token = known.get(symbol.replace('NSE:', ''));
      if (token === undefined) {
        skipped.push(symbol);
        process.stdout.write(`${place} not on Kite's list, skipped\n`);
        continue;
      }
      let saved = 0;
      for (const range of missingRanges({ from, to }, stored.get(symbol))) {
        const file = await downloadCandles({
          client,
          tokens: new Map([[symbol, token]]),
          ...range,
          wait: (ms) => new Promise((done) => setTimeout(done, ms)),
        });
        saved += await store.save(symbol, file[symbol]);
      }
      process.stdout.write(
        `${place} ${
          saved > 0 ? `saved ${saved} one-minute candles` : 'already complete'
        }\n`,
      );
    }
    process.stdout.write(
      `Done${
        skipped.length > 0 ? `, except ${skipped.join(', ')}` : ''
      }. Next: npm run history:test\n`,
    );
  } finally {
    await pool.end();
  }
}

main()
  .then(() => process.exit(0))
  .catch((error: unknown) => {
    // A refused database connection has an empty message and only a code.
    const { message, code } = error as { message?: string; code?: string };
    process.stderr.write(
      `history:download failed: ${message || code || String(error)}\n` +
        'What was saved is kept. Run the same command again to go on.\n',
    );
    process.exit(1);
  });
