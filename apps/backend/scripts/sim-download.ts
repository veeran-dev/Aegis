import 'dotenv/config';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { formatIst } from '../src/clock/ist';
import { instrumentConfig } from '../src/config/instruments';
import { simulatorConfig } from '../src/config/simulator';
import { readCandleFolder } from '../src/simulator/candleDays';
import { downloadCandles } from '../src/simulator/candleDownload';
import { instrumentTokens, login } from './kiteLogin';

// Downloads 1-minute candles for the simulator, for days Aegis did not record.
// Reads market data only. Stop Aegis first: a second Kite login ends the first
// one, and the login page needs the same port.
//
//   npm run sim:download -- --symbol NSE:TCS --symbol NSE:INFY [--days 90]
//   npm run sim:download                 the stocks downloaded before, 90 days

const DAY_MS = 86_400_000;
/** Earlier sessions the first simulated day needs, in calendar days. */
const WARM_UP_DAYS = 21;
const USAGE =
  'usage: npm run sim:download -- --symbol NSE:TCS [--symbol ...] [--days 90]';

function parseArgs(argv: string[]): { symbols: string[]; days: number } {
  const symbols: string[] = [];
  let days = 90;
  for (let i = 0; i < argv.length; i += 2) {
    const value = argv[i + 1];
    if (argv[i] === '--symbol' && /^NSE:[A-Z0-9&._-]+$/.test(value ?? '')) {
      symbols.push(value);
    } else if (argv[i] === '--days' && /^\d{1,3}$/.test(value ?? '')) {
      days = Number(value);
    } else throw new Error(USAGE);
  }
  return { symbols, days };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const directory = resolve(simulatorConfig.candleDir);
  const index = instrumentConfig.indexSymbol;
  const stocks =
    args.symbols.length > 0
      ? args.symbols
      : Object.keys(readCandleFolder(directory)).filter((s) => s !== index);
  if (stocks.length === 0) throw new Error(USAGE);

  // Today counts only once its session is over.
  const now = new Date();
  const over = formatIst(now).slice(11, 16) >= '15:30';
  const to = formatIst(over ? now : new Date(now.getTime() - DAY_MS)).slice(
    0,
    10,
  );
  const from = new Date(Date.parse(to) - (args.days + WARM_UP_DAYS) * DAY_MS)
    .toISOString()
    .slice(0, 10);

  const client = await login();
  const known = await instrumentTokens(client);
  const symbols = [...new Set([index, ...stocks])];
  const tokens = new Map<string, number>();
  for (const symbol of symbols) {
    const token = known.get(symbol.replace('NSE:', ''));
    if (token === undefined) throw new Error(`${symbol} is not on Kite's list`);
    tokens.set(symbol, token);
  }
  const file = await downloadCandles({
    client,
    tokens,
    from,
    to,
    wait: (ms) => new Promise((done) => setTimeout(done, ms)),
    onSymbol: (symbol) => process.stdout.write(`  ${symbol}\n`),
  });

  mkdirSync(directory, { recursive: true });
  const name = `${to}_${args.days}-days_${stocks.length}-stocks_${formatIst(now)
    .slice(11, 19)
    .replace(/:/g, '')}.json.gz`;
  // Written aside first, so a stopped run never leaves half a file.
  const path = join(directory, name);
  writeFileSync(`${path}.part`, gzipSync(JSON.stringify(file)));
  renameSync(`${path}.part`, path);
  process.stdout.write(
    `Saved ${path}. Reload the simulator page to see the days.\n`,
  );
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(1);
  },
);
