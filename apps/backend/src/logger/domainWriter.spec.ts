import { InProcessBus } from '../bus/inProcessBus';
import { SimClock } from '../clock/simClock';
import { riskSignal } from '../../test/factories/risk';
import { RecordingLogger } from '../../test/mocks/memoryEventStore';
import type { Position } from '../types/order';
import { DomainWriter } from './domainWriter';

const SIGNAL_ID = '0190f3a2-7c1e-7b3a-8d2f-1a2b3c4d5e6f';

function setup(failOn?: string) {
  const clock = new SimClock(new Date('2026-12-17T05:00:00.000Z'));
  const logger = new RecordingLogger();
  const hub = new InProcessBus(clock, 'paper', logger);
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const writer = new DomainWriter(
    {
      query: (async (sql: string, params: unknown[] = []) => {
        if (failOn && sql.includes(failOn)) throw new Error('db down');
        queries.push({ sql, params });
        return { rows: [] };
      }) as never,
    },
    'paper',
    logger,
  );
  writer.attach(hub);
  return { hub, writer, queries, logger };
}

const position = (signalId: string): Position => ({
  id: 'pos-1',
  signalId,
  symbol: 'NSE:TCS',
  side: 'BUY',
  state: 'OPEN_FULL',
  quantity: 50,
  entryPrice: 500.7,
  stopLoss: 497.7,
  t1: 503.6,
  t2: 505.5,
  realizedPnl: 0,
  openedAt: new Date('2026-12-17T05:00:00.000Z'),
});

describe('DomainWriter', () => {
  it('writes signals, decisions and positions in event order', async () => {
    const { hub, writer, queries } = setup();
    const signal = riskSignal({ id: SIGNAL_ID });

    hub.forModule('signal-engine').emit('signal.created', signal);
    hub.forModule('risk-manager').emit('risk.approved', {
      signal,
      decision: {
        signalId: SIGNAL_ID,
        approved: true,
        quantity: 50,
        checks: [],
        decidedAt: new Date(),
      },
    });
    hub.forModule('execution').emit('position.opened', position(SIGNAL_ID));
    await writer.settle();

    expect(queries.map((q) => q.sql.match(/INSERT INTO (\w+)/)?.[1])).toEqual([
      'signals',
      'risk_decisions',
      'positions',
    ]);
    expect(queries[2].params).toContain(SIGNAL_ID);
  });

  it('skips positions that belong to no stored signal (manual positions)', async () => {
    const { hub, writer, queries } = setup();

    hub
      .forModule('execution')
      .emit('position.opened', position('manual:NSE:TCS'));
    await writer.settle();

    expect(queries).toEqual([]);
  });

  it('logs a failing write and keeps writing later events', async () => {
    const { hub, writer, queries, logger } = setup('INTO signals');
    const signal = riskSignal({ id: SIGNAL_ID });

    hub.forModule('signal-engine').emit('signal.created', signal);
    hub.forModule('execution').emit('position.opened', position(SIGNAL_ID));
    await writer.settle();

    expect(queries).toHaveLength(1);
    expect(logger.lines.some((l) => l.level === 'error')).toBe(true);
  });

  it('upserts one watchlist row per scanned stock, latest stage wins', async () => {
    const { hub, writer, queries } = setup();

    hub.forModule('scanner').emit('watchlist.selected', {
      tradeDate: '2026-12-17',
      stage: 'PRE_OPEN',
      decidedAt: new Date('2026-12-17T03:42:00.000Z'),
      selected: ['NSE:TCS'],
      candidates: [
        {
          symbol: 'NSE:TCS',
          sector: 'IT',
          relVolume: 1.8,
          avgRangePct: 1.9,
          gapPct: 0.6,
          newsScore: 0,
          fundamentalTier: 'UNSCORED',
          score: 0.62,
          rank: 1,
          selected: true,
        },
        {
          symbol: 'NSE:SBIN',
          newsScore: 0,
          fundamentalTier: 'UNSCORED',
          score: 0,
          selected: false,
          excludedReason: 'in ASM/GSM list',
        },
      ],
    });
    await writer.settle();

    expect(queries).toHaveLength(2);
    expect(queries[0].sql).toContain('ON CONFLICT (trade_date, mode, symbol)');
    expect(queries[0].params.slice(0, 7)).toEqual([
      '2026-12-17',
      'paper',
      'NSE:TCS',
      'PRE_OPEN',
      true,
      1,
      0.62,
    ]);
    expect(queries[1].params).toContain('in ASM/GSM list');
  });
});
