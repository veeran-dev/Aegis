import 'dotenv/config';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { REFERENCE_DATA_DIR } from '../src/config/referenceData';
import { riskConfig } from '../src/config/risk';
import {
  KiteAuthService,
  type MarketDataClient,
} from '../src/market-data/kite-auth/kite-auth.service';
import { CandleCache, LoginExpiredError } from '../src/research/candleCache';
import { inPlayPlan as plan } from '../src/research/plan';
import {
  findTrades,
  formatReport,
  netRows,
  type Trade,
} from '../src/research/stocksInPlay';
import { parseConstituentsCsv } from '../src/scanner/universe';

// Test 1 of docs/research/stocks-in-play.md. Reads candles from Kite, writes
// only to data/research/, and has no options for the rules on purpose.
// Stop Aegis first: a second Kite login ends the first one, and the login
// page needs the same port.
//
//   npm run research:in-play            download what is missing, then report
//   npm run research:in-play -- --check  try the login and 3 stocks, no results

const DATA_DIR = join(__dirname, '../data/research');
const INDEX = 'NIFTY 50';
const PORT = 3000;

const say = (text: string) => process.stdout.write(`${text}\n`);
const wait = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Same login as the app, on the redirect address Kite already knows. */
function login(): Promise<MarketDataClient> {
  const auth = new KiteAuthService();
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);
      const reply = (status: number, text: string) => {
        res.writeHead(status, {
          'Content-Type': 'text/plain',
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
        });
        res.end(text);
      };
      const handle = async () => {
        if (url.pathname === '/kite/login') {
          res.writeHead(302, {
            Location: auth.loginUrl(),
            'Cache-Control': 'no-store',
          });
          res.end();
        } else if (url.pathname === '/kite/callback') {
          await auth.completeLogin(
            url.searchParams.get('state'),
            url.searchParams.get('request_token'),
            url.searchParams.get('status'),
          );
          reply(200, 'Kite login completed. Go back to the terminal.');
          server.close();
          resolve(auth.marketDataClient());
        } else {
          reply(404, 'Not found');
        }
      };
      handle().catch((error: unknown) =>
        reply(400, error instanceof Error ? error.message : 'Login failed'),
      );
    });
    server.on('error', (error: NodeJS.ErrnoException) =>
      reject(
        error.code === 'EADDRINUSE'
          ? new Error(`Port ${PORT} is in use. Stop Aegis first, then retry.`)
          : error,
      ),
    );
    server.listen(PORT, '127.0.0.1', () =>
      say(`Open http://127.0.0.1:${PORT}/kite/login and log in to Kite.`),
    );
  });
}

async function instrumentTokens(
  client: MarketDataClient,
): Promise<Map<string, number>> {
  const rows = await client.getInstruments('NSE');
  return new Map(
    rows.map((r) => [String(r.tradingsymbol), Number(r.instrument_token)]),
  );
}

function universe(): string[] {
  const file = join(REFERENCE_DATA_DIR, plan.universeFile);
  if (!existsSync(file)) {
    throw new Error(
      `${file} is missing. Download "Index Constituent" from https://www.niftyindices.com/indices/equity/broad-based-indices/Nifty-500 and save it there.`,
    );
  }
  const symbols = parseConstituentsCsv(readFileSync(file, 'utf8')).symbols.map(
    (s) => s.replace(/^NSE:/, ''),
  );
  if (symbols.length < 400)
    throw new Error(`${file} lists only ${symbols.length} stocks.`);
  const seen = new Set<string>(plan.alreadySeen);
  return symbols.filter((s) => !seen.has(s));
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const check = args.length === 1 && args[0] === '--check';
  if (args.length > 0 && !check)
    throw new Error('usage: npm run research:in-play [-- --check]');
  const all = universe();
  const stocks = check ? all.slice(0, 3) : all;
  const directory = join(DATA_DIR, 'candles');
  const load = (cache: CandleCache, symbol: string, token?: number) =>
    cache.days(symbol, token, plan.from, plan.to);

  const stored = new CandleCache({ directory, client: undefined, wait });
  const missing: string[] = [];
  for (const symbol of [INDEX, ...stocks]) {
    if (!(await load(stored, symbol))) missing.push(symbol);
  }
  const failed: string[] = [];
  if (missing.length > 0) {
    say(`${missing.length} of ${stocks.length + 1} downloads left.`);
    const client = await login();
    const tokens = await instrumentTokens(client);
    const cache = new CandleCache({ directory, client, wait });
    for (const [i, symbol] of missing.entries()) {
      try {
        const token = tokens.get(symbol);
        if (token === undefined) throw new Error('not in the instrument list');
        await load(cache, symbol, token);
      } catch (error) {
        if (error instanceof LoginExpiredError) throw error;
        failed.push(symbol);
        say(
          `  ${symbol} skipped: ${
            error instanceof Error ? error.message : 'request failed'
          }`,
        );
      }
      if ((i + 1) % 25 === 0) say(`  ${i + 1} of ${missing.length} done`);
    }
  }

  const index = await load(stored, INDEX);
  if (!index) throw new Error('Nifty candles are missing; run it again.');
  if (check) {
    for (const symbol of stocks) {
      const days = await load(stored, symbol);
      say(`${symbol}: ${days ? Object.keys(days).length : 0} days`);
    }
    say(
      'Check finished. Run it without --check for the full download and result.',
    );
    return;
  }
  if (failed.length > stocks.length * 0.1) {
    throw new Error(
      `${failed.length} stocks failed, too many for a fair result. Run it again; finished downloads are kept.`,
    );
  }

  const trades: Trade[] = [];
  for (const symbol of stocks) {
    const days = await load(stored, symbol);
    if (days) trades.push(...findTrades(symbol, days, index, plan));
  }
  const report = formatReport(trades, riskConfig, plan);
  say(`\n${report}`);
  if (failed.length > 0) say(`Stocks without data: ${failed.join(', ')}`);
  writeFileSync(join(DATA_DIR, 'in-play-report.txt'), `${report}\n`);
  const inPlay = trades.filter((t) => t.inPlay);
  const net = netRows(inPlay, plan.costs.slippagePct, plan);
  writeFileSync(
    join(DATA_DIR, 'in-play-trades.csv'),
    [
      'symbol,date,time,side,opening_volume_ratio,strength_pct,entry,stop,exit,exit_time,gross_pct,net_pct',
      ...inPlay.map((t, i) =>
        [
          t.symbol,
          t.date,
          t.time,
          t.side,
          t.openingVolumeRatio.toFixed(2),
          t.strengthPct.toFixed(2),
          t.entry,
          t.stop,
          t.exit,
          t.exitTime,
          t.grossPct.toFixed(3),
          net[i].pct.toFixed(3),
        ].join(','),
      ),
    ].join('\n') + '\n',
  );
  say(`Saved in ${DATA_DIR}`);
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
