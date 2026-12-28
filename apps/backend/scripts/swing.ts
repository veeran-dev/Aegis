import 'dotenv/config';
import { Pool } from 'pg';
import { RealClock } from '../src/clock/realClock';
import { loadSwingEnv } from '../src/config/env';
import { swingConfig } from '../src/config/swing';
import { swingRiskConfig } from '../src/config/swingRisk';
import { openAccount } from '../src/swing/account';
import { isLastSessionOfMonth, nextSession } from '../src/swing/calendar';
import { NseSwingSource } from '../src/swing/nseSource';
import { PgSwingStore } from '../src/swing/pgStore';
import { formatAccount, formatDays, formatList } from '../src/swing/report';
import { SwingService } from '../src/swing/service';

// Monthly swing rule on paper (docs/swing.md). It needs no Kite login, places
// no orders and can run while the intraday system is running.
//
//   npm run swing:list           today's ranking, nothing is recorded
//   npm run swing                bring the paper account up to date
//   npm run swing -- --resume    allow buying again after a large fall

/** Held for the whole run, so that two runs cannot write at once. */
const LOCK = 7_140_012;
const print = (text = ''): void => void process.stdout.write(`${text}\n`);

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const unknown = args.filter((a) => a !== '--list' && a !== '--resume');
  if (unknown.length) throw new Error(`Unknown option ${unknown.join(' ')}`);
  const env = loadSwingEnv();
  const listOnly = args.includes('--list');
  if (!listOnly && !env.enabled) {
    print('Swing is switched off, so the paper account was not touched.');
    print('Set SWING_MODE=on in .env, or run `npm run swing:list`.');
    return;
  }

  const pool = new Pool({ connectionString: env.databaseUrl, max: 6 });
  const lock = await pool.connect();
  try {
    const { rows } = await lock.query<{ ok: boolean }>(
      'SELECT pg_try_advisory_lock($1) AS ok',
      [LOCK],
    );
    if (!rows[0].ok) throw new Error('Another swing command is still running');
    const store = new PgSwingStore(pool, {
      swing: swingConfig,
      risk: swingRiskConfig,
    });
    const service = new SwingService({
      clock: new RealClock(),
      source: new NseSwingSource(),
      store,
      progress: print,
    });
    if (args.includes('--resume')) {
      const state = await service.resume();
      print(`Buying is allowed again from ${state.date}.`);
      return;
    }

    const newest = await service.download();
    if (listOnly) {
      const state =
        (await store.latestState()) ?? openAccount(newest, swingConfig.capital);
      print(`\nRanking after the close of ${newest} (nothing is recorded)`);
      if (!isLastSessionOfMonth(newest)) {
        print('This is a preview: the rule acts only at the end of a month.');
      }
      print(`\n${formatList(await service.list(newest, state), swingConfig)}`);
      return;
    }

    const records = await service.catchUp(newest);
    const state = await store.latestState();
    if (!state) {
      print(
        `\nPrices are loaded up to ${newest}. The paper account starts after the close of ${swingConfig.startDate}.`,
      );
      return;
    }
    if (records.length) print(`\n${formatDays(records)}`);
    const first = await store.day(swingConfig.startDate);
    const last = await store.day(state.date);
    const market = (bars: typeof last.bars) =>
      bars.find((b) => b.symbol === swingConfig.rule.marketSymbol)?.close;
    print(
      `\n${formatAccount(
        state,
        { capital: swingConfig.capital, marketClose: market(first.bars) },
        market(last.bars),
      )}`,
    );
    const list = [...records].reverse().find((r) => r.list)?.list;
    if (list) {
      print(`\nMonthly list of ${list.ranking.date}`);
      print(formatList(list, swingConfig));
    }
    if (state.plan && (state.plan.buys.length || state.plan.sells.length)) {
      print(
        `\nThe paper account trades this list at the open of ${nextSession(
          state.date,
        )}. Run this command again after 18:00 that day.`,
      );
    }
  } finally {
    lock.release(true);
    await pool.end();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    `swing failed: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exit(1);
});
