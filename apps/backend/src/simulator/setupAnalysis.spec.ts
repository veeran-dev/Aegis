import type { DayResult, TradeResult } from './compare';
import { FUNNEL_STAGES, type Funnel } from './observer';
import { analyseSetup } from './setupAnalysis';

const trade = (over: Partial<TradeResult> = {}): TradeResult => ({
  date: '2026-12-22',
  symbol: 'NSE:TCS',
  side: 'BUY',
  setup: 'ORB',
  quantity: 10,
  entry: 100,
  exitReason: 'TARGET',
  grossPnl: 150,
  charges: 50,
  netPnl: 100,
  r: 1,
  ...over,
});
const day = (over: Partial<DayResult> = {}): DayResult => ({
  date: '2026-12-22',
  symbols: 1,
  signals: 0,
  approved: 0,
  unfilled: 0,
  trades: [],
  rejected: [],
  filtered: [],
  skipReasons: {},
  ...over,
});
const funnel = (reached: Partial<Funnel>): Funnel =>
  Object.fromEntries(
    FUNNEL_STAGES.map((stage) => [stage, reached[stage] ?? 0]),
  ) as Funnel;
const report = (reached: Partial<Funnel> = {}, blockers = {}) => ({
  funnel: funnel({ candles5m: 75, evaluated: 75, ...reached }),
  blockers,
});

describe('analyseSetup', () => {
  it('adds up trades by setup, exit and stock', () => {
    const a = analyseSetup(
      [
        day({
          signals: 2,
          approved: 2,
          trades: [
            trade(),
            trade({
              symbol: 'NSE:INFY',
              exitReason: 'STOP',
              grossPnl: -100,
              netPnl: -150,
              r: -1.5,
            }),
          ],
        }),
      ],
      [report()],
    );
    expect(a.totals).toMatchObject({ trades: 2, wins: 1, netPnl: -50 });
    expect(a).toMatchObject({
      averageR: -0.25,
      averageWin: 100,
      averageLoss: -150,
      days: [{ date: '2026-12-22', trades: 2, netPnl: -50 }],
    });
    expect(a.bySetup).toEqual([
      {
        name: 'Opening range breakout',
        trades: 2,
        wins: 1,
        netPnl: -50,
        r: -0.5,
      },
    ]);
    expect(a.byExit.map((g) => g.name)).toEqual(['Final target', 'Stop hit']);
    expect(a.bySymbol.map((g) => g.name)).toEqual(['TCS', 'INFY']);
    expect(a.findings).toEqual([
      'Lost ₹50 after charges in 2 trades over 1 day. 1 won.',
      'It was ₹50 up before charges. Charges of ₹100 turned that into a loss.',
      expect.stringContaining('2 trades is too few to trust'),
    ]);
  });

  it('says when one trade made the whole profit', () => {
    const a = analyseSetup(
      [day({ trades: [trade({ netPnl: 500 }), trade({ netPnl: -100 })] })],
      [report()],
    );
    expect(a.findings).toContain(
      'One trade made all of the profit. Without it, this lost money.',
    );
  });

  it('explains a day without signals from the stage where it stopped', () => {
    const first = (reached: Partial<Funnel>, blockers = {}) =>
      analyseSetup([day()], [report(reached, blockers)]).findings;
    expect(first({ passedGates: 60 })).toEqual([
      'No trades, because no entry signal appeared. Nifty never allowed a direction.',
    ]);
    expect(
      first({ passedGates: 60, regimeOk: 9, biasOk: 9 }, { ORB: { A4: 7 } }),
    ).toEqual([
      'No trades, because no entry signal appeared. The rule that failed most was “Breakout volume too low”.',
    ]);
  });

  it('names the risk check that rejected every signal', () => {
    const a = analyseSetup(
      [
        day({
          signals: 1,
          rejected: [
            {
              time: '10:00',
              symbol: 'NSE:TCS',
              side: 'BUY',
              setup: 'ORB',
              entry: 100,
              stopLoss: 99.7,
              sizeMultiplier: 1,
              failed: ['COST_TO_RISK: charges ₹53.30: too much'],
            },
          ],
        }),
      ],
      [report()],
    );
    expect(a.rejectReasons).toEqual([
      { label: 'Costs too high for the risk', count: 1 },
    ]);
    expect(a.rejected[0].failed).toEqual([
      'Costs too high for the risk (charges ₹53.30: too much)',
    ]);
    expect(a.findings[0]).toContain('1 signal appeared, but the risk checks');
  });

  it('says when an approved entry was never reached', () => {
    const a = analyseSetup(
      [day({ signals: 1, approved: 1, unfilled: 1 })],
      [report()],
    );
    expect(a.findings[0]).toContain('price never reached the entry');
  });
});
