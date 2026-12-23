import {
  buildTimeline,
  type EvaluationRow,
  type TimelineInput,
} from './timeline';
import { describeRule, ruleLabel } from './ruleGlossary';

const DATE = '2026-12-22';
const at = (hhmmss: string) => new Date(`${DATE}T${hhmmss}+05:30`);
const ok = (id: string, detail = '') => ({
  id,
  passed: true,
  required: true,
  detail,
});
const fail = (id: string, detail = '') => ({
  id,
  passed: false,
  required: true,
  detail,
});

const ORB_ALL = [
  'A_WINDOW',
  'A_DAYTYPE',
  'A_GAP',
  'A1',
  'A2',
  'A3',
  'A4',
  'A5',
  'A6',
];

function evaluation(
  time: string,
  fields: Partial<EvaluationRow> = {},
): EvaluationRow {
  return {
    ts: at(time),
    layer: 3,
    regime: 'TREND_DOWN',
    bias: 'SHORT',
    setupTried: ['LEVEL_BREAKOUT'],
    results: [
      ok('B1'),
      ok('B2'),
      ok('B3'),
      ok('B4'),
      fail('B5', 'volume ratio 0.27 >= 1.8'),
    ],
    outcome: 'SKIPPED',
    reason: 'no setup fired',
    ...fields,
  };
}

function day(overrides: Partial<TimelineInput> = {}): TimelineInput {
  return {
    symbol: 'NSE:TMCV',
    date: DATE,
    pick: {
      selected: true,
      rank: 2,
      score: 0.71,
      relVolume: 2.4,
      gapPct: -1.1,
      avgRangePct: 2.3,
      newsScore: 0,
      sector: 'AUTOMOBILE AND AUTO COMPONENTS',
      decidedAt: at('09:12:05'),
    },
    evaluations: [
      evaluation('09:20:02', {
        layer: 0,
        regime: 'UNKNOWN',
        bias: 'NONE',
        results: [
          ok('G1'),
          fail('G3', 'no entries before 09:30 (opening range forming)'),
        ],
        reason: 'gates failed: G3',
      }),
      evaluation('09:25:02', {
        layer: 0,
        regime: 'UNKNOWN',
        bias: 'NONE',
        results: [
          ok('G1'),
          fail('G3', 'no entries before 09:30 (opening range forming)'),
        ],
        reason: 'gates failed: G3',
      }),
      evaluation('09:30:01'),
      evaluation('09:35:01'),
      evaluation('09:40:02', {
        results: [
          ok('B1'),
          ok('B2'),
          ok('B3'),
          ok('B4'),
          fail('B5', 'volume ratio 0.31 >= 1.8'),
        ],
      }),
      // ORB fully checked, only volume failed: a near miss.
      evaluation('09:45:02', {
        setupTried: ['ORB'],
        results: ORB_ALL.map((id) =>
          id === 'A4' ? fail(id, 'volume ratio 0.77 >= 1.5') : ok(id),
        ),
      }),
      // ORB stopped at the day-type gate: NOT a near miss.
      evaluation('09:50:02', {
        setupTried: ['ORB'],
        results: [ok('A_WINDOW'), fail('A_DAYTYPE', 'day type RANGE_LIKELY')],
      }),
      evaluation('09:55:01', {
        outcome: 'SIGNAL',
        layer: 6,
        reason: undefined,
      }),
      evaluation('14:15:01', {
        bias: 'NONE',
        layer: 2,
        reason: 'bias NONE not tradable in TREND_DOWN',
      }),
    ],
    signals: [
      {
        id: 'sig-1',
        ts: at('09:55:01'),
        side: 'SELL',
        setup: 'ORB',
        entry: 409.5,
        stopLoss: 412,
        riskPerShare: 2.5,
        t1: 405.75,
        t2: 402,
      },
    ],
    risk: [
      {
        signalId: 'sig-1',
        ts: at('09:55:02'),
        approved: true,
        quantity: 40,
        checks: [ok('KILL_SWITCH'), ok('COST_TO_RISK')],
      },
    ],
    orders: [],
    positions: [
      {
        id: 'pos-1',
        signalId: 'sig-1',
        side: 'SELL',
        quantity: 40,
        entryPrice: 409.45,
        stopLoss: 409.45,
        t1: 405.75,
        t2: 402,
        exitPrice: 404.2,
        exitReason: 'TRAILING_STOP',
        realizedPnl: 160,
        openedAt: at('10:01:10'),
        closedAt: at('11:42:00'),
      },
    ],
    stopMoves: [
      { positionId: 'pos-1', ts: at('10:20:00'), stopLoss: 412 },
      { positionId: 'pos-1', ts: at('10:35:00'), stopLoss: 409.45 },
    ],
    news: [
      {
        id: 'n1',
        ts: at('10:05:00'),
        category: 'ORDER_WIN',
        sentiment: -0.4,
        impact: 'HIGH',
        summary: 'Plant shutdown announced',
      },
    ],
    openingRange: { high: 414.2, low: 409.6 },
    ...overrides,
  };
}

const kinds = (input: TimelineInput) =>
  buildTimeline(input).events.map((e) => e.kind);

describe('buildTimeline', () => {
  it('tells the day in order with repeats merged', () => {
    expect(kinds(day())).toEqual([
      'pick',
      'regime', // unknown
      'bias', // none
      'checks', // 09:20-09:25 before 09:30, x2
      'regime', // trend down
      'bias', // short
      'checks', // 09:30-09:40 breakout volume, x3
      'near_miss', // 09:45 ORB volume
      'checks', // 09:50 ORB day type (stopped early)
      'signal',
      'risk_approved',
      'entry',
      'news',
      'stop_moved', // 412 equals the initial stop: skipped; 409.45 is a move
      'exit',
      'bias', // 14:15 none
      'checks',
    ]);
  });

  it('merges identical consecutive checks, keeping the latest values', () => {
    const merged = buildTimeline(day()).events.filter(
      (e) => e.kind === 'checks',
    )[1];
    expect(merged.count).toBe(3);
    expect(merged.at).toBe(at('09:30:01').toISOString());
    expect(merged.until).toBe(at('09:40:02').toISOString());
    expect(merged.title).toBe(
      'No setup: Level breakout – breakout volume too low',
    );
    expect(merged.details).toEqual([
      `Level breakout: ${describeRule('B5', 'volume ratio 0.31 >= 1.8')}`,
    ]);
    // A check is about the candle that just closed.
    expect(merged.candle).toBe(at('09:25:00').toISOString());
  });

  it('the day starts with "not known yet", not with a change', () => {
    const events = buildTimeline(day()).events;
    expect(events[1].title).toBe('Nifty regime not known yet');
    expect(events[2]).toMatchObject({
      title: 'No direction for the stock yet (bias none)',
    });
    expect(events[2].marker).toBeUndefined();
    const lost = events.filter((e) => e.kind === 'bias').pop();
    expect(lost).toMatchObject({
      title: 'Stock direction lost (bias none)',
      marker: 'bias',
    });
  });

  it('a near miss needs the whole setup checked; an early stop is just a check', () => {
    const events = buildTimeline(day()).events;
    const miss = events.find((e) => e.kind === 'near_miss');
    expect(miss).toMatchObject({
      title: 'Near miss: Opening range breakout – breakout volume too low',
      marker: 'near_miss',
      tone: 'warn',
    });
    const early = events.find((e) => e.title.includes('day type'));
    expect(early?.kind).toBe('checks');
  });

  it('signal, risk, entry, stop move and exit carry markers, prices and R', () => {
    const events = buildTimeline(day()).events;
    const byKind = (k: string) => events.find((e) => e.kind === k);
    expect(byKind('signal')).toMatchObject({
      marker: 'signal',
      side: 'SELL',
      price: 409.5,
    });
    expect(byKind('risk_approved')?.title).toBe(
      'Risk approved: 40 shares, ₹100 at risk',
    );
    expect(byKind('entry')).toMatchObject({
      marker: 'entry',
      title: 'Entered short: 40 @ 409.45',
    });
    expect(byKind('stop_moved')).toMatchObject({
      title: 'Stop moved to 409.45',
      details: ['was 412'],
    });
    expect(byKind('exit')).toMatchObject({
      marker: 'exit',
      tone: 'good',
      title: 'Exited @ 404.2 (trailing stop)',
      details: ['P&L ₹160 before charges, +1.6R'],
    });
    expect(byKind('news')).toMatchObject({ marker: 'news', tone: 'warn' });
  });

  it('a risk rejection names each failed check in plain words', () => {
    const t = buildTimeline(
      day({
        positions: [],
        stopMoves: [],
        risk: [
          {
            signalId: 'sig-1',
            ts: at('09:55:02'),
            approved: false,
            quantity: 0,
            checks: [
              ok('KILL_SWITCH'),
              fail('COST_TO_RISK', 'costs 0.21R > 0.15R'),
            ],
          },
        ],
      }),
    );
    const rejected = t.events.find((e) => e.kind === 'risk_rejected');
    expect(rejected?.title).toBe(
      `Risk rejected: ${ruleLabel('COST_TO_RISK').toLowerCase()}`,
    );
    expect(rejected?.details).toEqual([
      describeRule('COST_TO_RISK', 'costs 0.21R > 0.15R'),
    ]);
    expect(t.events.find((e) => e.kind === 'signal')?.marker).toBe(
      'signal_rejected',
    );
    expect(t.stoppedAt).toBe('Risk OK');
  });

  it('funnel and where the stock stopped', () => {
    const t = buildTimeline(
      day({ signals: [], risk: [], positions: [], stopMoves: [] }),
    );
    expect(t.funnel).toMatchObject({
      evaluated: 9,
      passedGates: 7,
      regimeOk: 7,
      biasOk: 6,
      setupFired: 1,
      signals: 0,
    });
    expect(t.stoppedAt).toBe('Signal');
  });

  it('overlays: opening range and the position lines', () => {
    const t = buildTimeline(day());
    expect(t.overlays.openingRange).toEqual({
      high: 414.2,
      low: 409.6,
      from: at('09:15:00').toISOString(),
      to: at('09:30:00').toISOString(),
    });
    expect(t.overlays.positions).toEqual([
      {
        side: 'SELL',
        entry: 409.45,
        stop: 412,
        t1: 405.75,
        t2: 402,
        from: at('10:01:10').toISOString(),
        to: at('11:42:00').toISOString(),
      },
    ]);
  });

  it('keeps abbreviations in titles', () => {
    const t = buildTimeline(
      day({
        evaluations: [
          evaluation('10:05:01', {
            setupTried: ['VWAP_PULLBACK'],
            results: [
              ok('C1'),
              ok('C1_TREND'),
              ok('C2'),
              fail('C3', 'pullback has 0 candles, need 2'),
            ],
          }),
        ],
      }),
    );
    expect(t.events.find((e) => e.kind === 'checks')?.title).toBe(
      'No setup: VWAP pullback – pullback never formed (or missed the VWAP zone)',
    );
    const rsi = buildTimeline(
      day({
        evaluations: [
          evaluation('10:05:01', {
            setupTried: ['VWAP_PULLBACK'],
            results: [
              'C_WINDOW',
              'C1',
              'C1_TREND',
              'C2',
              'C3',
              'C4',
              'C5',
              'C6',
              'C7',
            ].map((id) => (id === 'C7' ? fail(id, 'RSI 81') : ok(id))),
          }),
        ],
      }),
    );
    expect(rsi.events.find((e) => e.kind === 'near_miss')?.title).toBe(
      'Near miss: VWAP pullback – RSI out of range',
    );
  });

  it('an empty day is empty, without a stopped-at stage', () => {
    const t = buildTimeline({
      symbol: 'NSE:TCS',
      date: DATE,
      evaluations: [],
      signals: [],
      risk: [],
      orders: [],
      positions: [],
      stopMoves: [],
      news: [],
    });
    expect(t.events).toEqual([]);
    expect(t.stoppedAt).toBeUndefined();
  });

  it('an unfilled entry is reported; a stock that was not picked says why', () => {
    const t = buildTimeline(
      day({
        pick: {
          ...(day().pick as NonNullable<TimelineInput['pick']>),
          selected: false,
          rank: 31,
          skippedReason: 'sector X already has 3',
        },
        positions: [],
        stopMoves: [],
        orders: [
          {
            id: 'o1',
            signalId: 'sig-1',
            kind: 'ENTRY',
            side: 'SELL',
            status: 'CANCELLED',
            quantity: 40,
            filledQty: 0,
            updatedAt: at('10:10:00'),
          },
        ],
      }),
    );
    expect(t.events[0].title).toBe('Not picked: sector X already has 3');
    expect(t.events.find((e) => e.kind === 'entry_unfilled')?.title).toBe(
      'Entry not filled (cancelled)',
    );
  });
});

describe('rule glossary', () => {
  it('describes a rule with its stored numbers, and falls back to the id', () => {
    expect(describeRule('B5', 'volume ratio 0.27 >= 1.8')).toBe(
      'Breakout volume too low (volume ratio 0.27 >= 1.8)',
    );
    expect(ruleLabel('Z9')).toBe('Z9');
  });
});

describe('penalty score (shadow mode) in the timeline', () => {
  const shadow = {
    id: 'SCORE_SHADOW',
    passed: true,
    required: false,
    detail: 'ORB BUY: 15 points',
  };

  it('shows the score and keeps scored checks apart from unscored ones', () => {
    const plain = evaluation('10:00:01', { layer: 2, reason: 'no bias' });
    const scored = evaluation('10:05:01', {
      layer: 2,
      reason: 'no bias',
      results: [shadow],
    });
    const rows = buildTimeline(
      day({
        evaluations: [plain, scored],
        signals: [],
        risk: [],
        orders: [],
        positions: [],
        stopMoves: [],
        news: [],
      }),
    ).events.filter((e) => e.kind === 'checks');
    expect(rows).toHaveLength(2);
    expect(rows[0].details.join()).not.toContain('Score');
    expect(rows[1].details).toContain(
      'Score (information only) (ORB BUY: 15 points)',
    );
  });
});
