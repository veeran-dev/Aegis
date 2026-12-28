import { riskSignal } from '../../test/factories/risk';
import { istAt } from '../../test/factories/signals';
import type { AnyEnvelope } from '../bus/envelope';
import type { Position } from '../types/order';
import type { DayResult, TradeResult } from './compare';
import { formatMonths, ReplayLog } from './replayLog';

const signal = riskSignal({
  id: 's1',
  symbol: 'NSE:TCS',
  side: 'BUY',
  setup: 'ORB',
  entry: 500,
  stopLoss: 496,
  riskPerShare: 4,
  t1: 510,
  t2: 510,
});
const position: Position = {
  id: 'p1',
  signalId: 's1',
  symbol: 'NSE:TCS',
  side: 'BUY',
  state: 'OPEN_FULL',
  quantity: 100,
  entryPrice: 500,
  stopLoss: 496,
  t1: 510,
  t2: 510,
  realizedPnl: 0,
  openedAt: istAt('10:25:00'),
};
const event = (type: string, payload: unknown, time = '10:20:00') =>
  ({
    type,
    payload,
    ts: istAt(time).toISOString(),
  } as unknown as AnyEnvelope);

function play(events: AnyEnvelope[], options = {}) {
  const lines: string[] = [];
  const log = new ReplayLog((line) => lines.push(line), options);
  log.begin('day');
  events.forEach((e) => log.observe(e));
  return lines.slice(1);
}

describe('ReplayLog', () => {
  it('tells a trade from the signal to the result after charges', () => {
    const lines = play([
      event('signal.created', signal),
      event('risk.approved', {
        signal,
        decision: { approved: true, quantity: 100, checks: [{}, {}] },
      }),
      event('position.opened', position, '10:25:00'),
      event('position.updated', { ...position, stopLoss: 501 }, '11:00:00'),
      event(
        'position.closed',
        {
          ...position,
          state: 'CLOSED',
          realizedPnl: 1_000,
          exitPrice: 510,
          exitReason: 'TARGET',
          closedAt: istAt('12:00:00'),
        },
        '12:00:00',
      ),
    ]);
    expect(lines).toHaveLength(5);
    expect(lines[0]).toBe(
      '  10:20  SIGNAL     TCS          BUY ORB: entry 500, stop 496 (0.80%), target 510 (2.00%)',
    );
    expect(lines[1]).toContain('all 2 risk checks passed, 100 shares');
    expect(lines[2]).toContain('BOUGHT     TCS          100 shares at 500.00');
    expect(lines[3]).toContain('STOP MOVED TCS          496 to 501');
    expect(lines[4]).toMatch(
      /12:00 {2}SOLD .* at 510\.00, Final target\. Gross ₹1000\.00 - charges ₹\d+\.\d\d = net ₹\d+\.\d\d \(2\.\d+R\)/,
    );
  });

  it("prints the morning plan with each stock's levels, or why it has none", () => {
    const lines = play([
      event('plan.ready', {
        at: istAt('08:40:00'),
        stage: 'BEFORE_OPEN',
        plans: [
          {
            symbol: 'NSE:TCS',
            sides: [
              {
                side: 'BUY',
                level: 505,
                source: "yesterday's high",
                stop: 500,
                target: 515,
              },
            ],
          },
          { symbol: 'NSE:ITC', sides: [], reason: 'too quiet' },
        ],
      }),
    ]);
    expect(lines[0]).toContain(
      "BUY above 505 (yesterday's high), stop 500, target 515",
    );
    expect(lines[1]).toMatch(/PLAN +ITC +no plan: too quiet/);
  });

  it('prints the ranked table above the levels when there is one', () => {
    const lines = play([
      event('plan.ready', {
        at: istAt('08:40:00'),
        stage: 'BEFORE_OPEN',
        plans: [
          {
            symbol: 'NSE:TCS',
            sides: [
              { side: 'BUY', level: 505, source: 'x', stop: 500, target: 515 },
            ],
            rank: {
              place: 1,
              verdict: 'PICK',
              price: 500,
              movePct: 2,
              quantity: 66,
              profit: 574.4,
              sizeMultiplier: 0.5,
            },
          },
        ],
      }),
    ]);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(
      /RANK +TCS +1\. PICK: price 500, BUY target 515, move 2\.00%, 66 shares, profit ₹574/,
    );
  });

  it('names every check that refused a signal, and entries that never filled', () => {
    const lines = play([
      event('signal.created', signal),
      event('risk.rejected', {
        signal,
        decision: {
          approved: false,
          checks: [
            { id: 'A', passed: true, detail: 'fine' },
            { id: 'COST_TO_RISK', passed: false, detail: '0.3R <= 0.15R' },
          ],
        },
      }),
      event('signal.expired', { signalId: 's1', reason: 'not filled in time' }),
      event('signal.expired', { signalId: 'other', reason: 'x' }),
    ]);
    expect(lines[1]).toContain('REJECTED   TCS          COST_TO_RISK: 0.3R');
    expect(lines[1]).not.toContain('fine');
    expect(lines[2]).toContain('NOT FILLED TCS          not filled in time');
    expect(lines).toHaveLength(3);
  });

  it('lists refused setups only when asked', () => {
    const refused = event('rule.evaluated', {
      symbol: 'NSE:TCS',
      outcome: 'SKIPPED',
      layer: 5,
      reason: 'stop rejected: S4',
      results: [{ id: 'S4', passed: false, required: true, detail: 'wide' }],
    });
    expect(play([refused])).toEqual([]);
    expect(play([refused], { refused: true })[0]).toContain(
      'NO SIGNAL  TCS          stop rejected: S4 (wide)',
    );
  });
});

describe('formatMonths', () => {
  it('adds up each month and the whole period', () => {
    const trade = (netPnl: number, r: number) =>
      ({ netPnl, r, charges: 10 } as TradeResult);
    const day = (date: string, trades: TradeResult[]) =>
      ({ date, trades } as DayResult);
    const rows = formatMonths([
      day('2026-07-30', [trade(100, 1)]),
      day('2026-07-31', []),
      day('2026-08-03', [trade(-50, -0.5), trade(20, 0.2)]),
    ])
      .split('\n')
      .map((line) => line.trim().split(/\s{2,}/));
    expect(rows[1]).toEqual([
      '2026-07',
      '2',
      '1',
      '100%',
      '10.00',
      '100.00',
      '1.00R',
    ]);
    expect(rows[2]).toEqual([
      '2026-08',
      '1',
      '2',
      '50%',
      '20.00',
      '-30.00',
      '-0.15R',
    ]);
    expect(rows[3]).toEqual([
      'all',
      '3',
      '3',
      '67%',
      '30.00',
      '70.00',
      '0.23R',
    ]);
  });
});
