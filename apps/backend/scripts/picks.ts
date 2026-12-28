import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { RealClock } from '../src/clock/realClock';
import { loadTradingEnv } from '../src/config/env';
import { picksConfig } from '../src/config/picks';
import { DalalosClient } from '../src/fundamental-analysis/dalalos.client';
import { FundamentalAnalysisService } from '../src/fundamental-analysis/fundamental-analysis.service';
import { FundamentalReportStore } from '../src/fundamental-analysis/fundamental-report.store';
import { AnthropicClient } from '../src/news/anthropicClient';
import { NseRssAnnouncementSource } from '../src/news/nseRssSource';
import { PgPicksStore } from '../src/picks/pgStore';
import { formatRun } from '../src/picks/report';
import { PicksService } from '../src/picks/service';
import { swingPrices, toFundamentals } from '../src/picks/sources';
import { fetchFoList, parseIndexList } from '../src/picks/universe';
import { NseSwingSource } from '../src/swing/nseSource';
import { PgSwingStore } from '../src/swing/pgStore';

// Makes the list of stocks for the next session (docs/picks.md). No Kite
// login, no orders. Run it after 18:00, or before 09:15 the next morning.
//
//   npm run picks              make and save the list, check earlier lists
//   npm run picks -- --show    only show it, save nothing
//   npm run picks -- --no-ai   leave the AI out (it is billed per use)

/** Same lock as the swing commands: all of them may save prices. */
const LOCK = 7_140_012;
const print = (text = ''): void => void process.stdout.write(`${text}\n`);
const list = (name: string) =>
  parseIndexList(readFileSync(resolve('data-ref', name), 'utf8'));

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const unknown = args.filter((a) => a !== '--show' && a !== '--no-ai');
  if (unknown.length) throw new Error(`Unknown option ${unknown.join(' ')}`);
  const env = loadTradingEnv();
  const key = process.env.DALALOS_API_KEY?.trim();
  const reports = new FundamentalReportStore();
  const analysis = new FundamentalAnalysisService(new DalalosClient(), reports);
  const pool = new Pool({ connectionString: env.databaseUrl, max: 6 });
  const lock = await pool.connect();
  try {
    const { rows } = await lock.query<{ ok: boolean }>(
      'SELECT pg_try_advisory_lock($1) AS ok',
      [LOCK],
    );
    if (!rows[0].ok) throw new Error('A swing or picks command is running');
    const clock = new RealClock();
    const service = new PicksService({
      clock,
      prices: swingPrices({
        clock,
        source: new NseSwingSource(),
        store: new PgSwingStore(pool, undefined),
        sessions: picksConfig.historySessions,
        progress: print,
      }),
      inputs: {
        foList: () => fetchFoList(),
        announcements: () => new NseRssAnnouncementSource().fetch(),
        ...(key && key !== 'replace-me'
          ? {
              fundamentals: async (symbol: string) =>
                toFundamentals(await analysis.report(symbol)),
            }
          : {}),
      },
      store: new PgPicksStore(pool),
      nifty100: list('ind_nifty100list.csv'),
      companies: list('ind_nifty500list.csv'),
      ...(env.anthropicApiKey && !args.includes('--no-ai')
        ? {
            ai: new AnthropicClient(env.anthropicApiKey, picksConfig.ai.model),
          }
        : {}),
      progress: print,
    });
    const show = args.includes('--show');
    const { run, settled, saved } = await service.run({ save: !show });
    print(`\n${formatRun(run)}`);
    if (settled.length) {
      print(`\nResults of earlier picks (after costs)`);
      for (const r of settled) {
        print(
          `${r.tradeDate} ${r.symbol.padEnd(12)} ${r.outcome.padEnd(
            6,
          )} ${r.netPct.toFixed(2)}%`,
        );
      }
    }
    if (saved) print('\nSaved. See it at /chart/picks.html while Aegis runs.');
    else if (!show) {
      print(
        `\nNot saved: the session of ${run.tradeDate} has already opened. Run this after 18:00 for the next one.`,
      );
    }
  } finally {
    lock.release(true);
    await pool.end();
    await reports.onApplicationShutdown();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    `picks failed: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exit(1);
});
