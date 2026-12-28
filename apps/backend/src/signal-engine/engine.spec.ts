import { InProcessBus } from '../bus/inProcessBus';
import type { AnyEnvelope, TypedEnvelope } from '../bus/envelope';
import type { BusEventType } from '../bus/events';
import { SimClock } from '../clock/simClock';
import type { IntradayTimeframe } from '../types/core';
import type { IndicatorSnapshot } from '../types/indicators';
import type { Order, Position } from '../types/order';
import {
  exampleOneWindow,
  istAt,
  levels,
  snapshot5m,
} from '../../test/factories/signals';
import { RecordingLogger } from '../../test/mocks/memoryEventStore';
import { rules, type RulesConfig } from '../config/rules';
import { SignalEngine } from './engine';
import type { IndicatorHistory } from './ports';
import {
  ConfigEventCalendar,
  ConfigSectors,
  NeutralNews,
} from './staticInputs';
import type { EventCalendar, SectorProvider, TickSizeProvider } from './ports';

const INDEX = 'NSE:NIFTY 50';
const TCS = 'NSE:TCS';
const INFY = 'NSE:INFY';

class FakeHistory implements IndicatorHistory {
  readonly bySymbol = new Map<string, IndicatorSnapshot[]>();
  getHistory(symbol: string, _tf: IntradayTimeframe, n: number) {
    return (this.bySymbol.get(symbol) ?? []).slice(-n);
  }
}

const fixedTick: TickSizeProvider = { tickSize: () => 0.05 };

/** A 5m or 15m snapshot of any symbol, ending at IST `end` ("HH:MM"). */
const snap = (
  symbol: string,
  end: string,
  timeframe: IntradayTimeframe = '5m',
  overrides: Partial<IndicatorSnapshot> = {},
): IndicatorSnapshot => ({
  ...snapshot5m(end, { symbol, timeframe }),
  ...overrides,
});

function harness(
  options: {
    sectors?: SectorProvider;
    stocks?: string[];
    calendar?: EventCalendar;
    config?: RulesConfig;
  } = {},
) {
  const clock = new SimClock(istAt('08:30:00'));
  const logger = new RecordingLogger();
  const hub = new InProcessBus(clock, 'paper', logger);
  const events: AnyEnvelope[] = [];
  hub.onAny((e) => {
    events.push(e);
  });
  const history = new FakeHistory();
  let counter = 0;
  const engine = new SignalEngine({
    clock,
    bus: hub.forModule('signal-engine'),
    history,
    news: new NeutralNews(),
    tickSizes: fixedTick,
    sectors: options.sectors ?? new ConfigSectors(),
    events: options.calendar ?? new ConfigEventCalendar(),
    logger,
    ...(options.config ? { config: options.config } : {}),
    newId: () => `sig-${++counter}`,
  });
  const stocks = options.stocks ?? [TCS, INFY];
  engine.start(stocks, INDEX);
  const bus = hub.forModule('market-data');
  const levelsBus = hub.forModule('levels');
  const exec = hub.forModule('execution');
  const risk = hub.forModule('risk-manager');
  const ofType = <K extends BusEventType>(type: K): TypedEnvelope<K>[] =>
    events.filter((e) => e.type === type) as TypedEnvelope<K>[];

  const emit = (s: IndicatorSnapshot) =>
    hub.forModule('indicators').emit('indicators.updated', s);
  return {
    clock,
    engine,
    history,
    bus,
    levelsBus,
    exec,
    risk,
    ofType,
    emit,
    events,
    hub,
  };
}

type Harness = ReturnType<typeof harness>;

/** Example 1 window for `symbol`, with the trigger candle volume ratio overridden. */
function pullbackWindow(symbol: string, volRatio = 1.4): IndicatorSnapshot[] {
  return exampleOneWindow().map((c, i, all) => ({
    ...c,
    symbol,
    volRatio: i === all.length - 1 ? volRatio : c.volRatio,
  }));
}

/** Levels, healthy feed and a TREND_UP Nifty, as at 10:45 IST. */
function openDay(
  h: Harness,
  symbols: string[] = [TCS, INFY],
  atrDaily: Record<string, number> = {},
) {
  h.hub
    .forModule('market-data')
    .emit('feed.health', { state: 'HEALTHY', staleSymbols: [] });
  h.levelsBus.emit('levels.ready', [
    levels({ symbol: INDEX, pdc: 24_000 }),
    ...symbols.map((symbol) =>
      levels({
        symbol,
        ...(atrDaily[symbol] ? { atrDaily: atrDaily[symbol] } : {}),
      }),
    ),
  ]);
  h.clock.advanceTo(istAt('10:45:02'));
  // Nifty above VWAP, EMA9 > EMA20, +0.42% -> TREND_UP; stocks: bias LONG
  h.emit(
    snap(INDEX, '10:45', '15m', {
      close: 24_100,
      open: 24_090,
      vwap: 24_050,
      ema9: 24_080,
      ema20: 24_020,
      adx14: 30,
    }),
  );
  h.emit(snap(INDEX, '10:45', '5m', { close: 24_100, vwap: 24_050 }));
  for (const symbol of symbols) {
    h.emit(
      snap(symbol, '10:45', '15m', {
        close: 500.4,
        ema9: 499,
        ema20: 497.9,
        vwap: 498.2,
      }),
    );
    h.emit(snap(symbol, '10:45', '5m'));
  }
}

/** Candle close at `end` for the index and the given stock windows. */
function closeCandle(
  h: Harness,
  end: string,
  windows: Record<string, IndicatorSnapshot[]>,
  options: { quarter?: boolean } = {},
) {
  h.clock.advanceTo(new Date(istAt(`${end}:00`).getTime() + 2_000));
  for (const [symbol, window] of Object.entries(windows))
    h.history.bySymbol.set(symbol, window);
  if (options.quarter) {
    h.emit(
      snap(INDEX, end, '15m', {
        close: 24_100,
        open: 24_090,
        vwap: 24_050,
        ema9: 24_080,
        ema20: 24_020,
        adx14: 30,
      }),
    );
  }
  h.emit(snap(INDEX, end, '5m', { close: 24_100, vwap: 24_050 }));
  for (const [symbol, window] of Object.entries(windows)) {
    const last = window[window.length - 1];
    if (options.quarter) {
      h.emit(
        snap(symbol, end, '15m', {
          close: 500.4,
          ema9: 499,
          ema20: 497.9,
          vwap: 498.2,
        }),
      );
    }
    h.emit(last);
  }
}

describe('SignalEngine', () => {
  it('applies G7 only to the symbol of a scoped event', () => {
    const h = harness({
      calendar: new ConfigEventCalendar({
        events: [
          {
            name: 'TCS results',
            at: '2026-12-17T11:10:00+05:30',
            scope: TCS,
          },
        ],
      }),
    });
    openDay(h);
    closeCandle(
      h,
      '11:00',
      { [TCS]: pullbackWindow(TCS), [INFY]: pullbackWindow(INFY) },
      { quarter: true },
    );
    expect(
      h.ofType('signal.created').map((event) => event.payload.symbol),
    ).toEqual([INFY]);
    const tcs = h
      .ofType('rule.evaluated')
      .find(
        (event) =>
          event.payload.symbol === TCS &&
          event.payload.ts.getTime() === istAt('11:00:00').getTime(),
      );
    expect(tcs?.payload.results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'G7', passed: false }),
      ]),
    );
  });

  it('emits a complete signal with correlationId, and rule.evaluated for every stock', () => {
    const h = harness();
    openDay(h);

    closeCandle(
      h,
      '11:00',
      { [TCS]: pullbackWindow(TCS), [INFY]: pullbackWindow(INFY, 1.3) },
      { quarter: true },
    );

    const signals = h.ofType('signal.created');
    expect(signals).toHaveLength(2);
    expect(signals[0].correlationId).toBe(signals[0].payload.id);
    expect(signals[0].payload).toMatchObject({
      symbol: TCS,
      entry: 500.65,
      stopLoss: 497.7,
      t1: 503.6,
      t2: 505.5,
    });
    const evaluated = h
      .ofType('rule.evaluated')
      .filter((e) => e.payload.ts.getTime() === istAt('11:00:00').getTime());
    expect(evaluated.map((e) => [e.payload.symbol, e.payload.outcome])).toEqual(
      [
        [INFY, 'SIGNAL'],
        [TCS, 'SIGNAL'],
      ],
    );
    expect(h.engine.stateOf(TCS)?.state).toBe('SIGNALED');
    expect(h.ofType('regime.updated').pop()?.payload).toMatchObject({
      regime: 'TREND_UP',
      diagnostics: {
        adx14: 30,
        trendStrength: 'TRENDING',
        volatility: 'UNKNOWN',
      },
    });
  });

  it('F6 counts a signal that is still waiting for its order', () => {
    const run = (sectors: Record<string, string>) => {
      const h = harness({ sectors: { sectorOf: (s: string) => sectors[s] } });
      openDay(h);
      closeCandle(
        h,
        '11:00',
        { [TCS]: pullbackWindow(TCS), [INFY]: pullbackWindow(INFY, 0.1) },
        { quarter: true },
      );
      const later = pullbackWindow(INFY).map((c) => ({
        ...c,
        ts: new Date(c.ts.getTime() + 5 * 60_000),
      }));
      closeCandle(h, '11:05', { [INFY]: later });
      h.clock.advanceTo(istAt('11:05:30'));
      return h.ofType('signal.created').map((e) => e.payload.symbol);
    };
    expect(run({ [TCS]: 'IT', [INFY]: 'IT' })).toEqual([TCS]);
    expect(run({ [TCS]: 'IT', [INFY]: 'BANK' })).toEqual([TCS, INFY]);
  });

  it('only evaluates stocks the scanner selected today', () => {
    const h = harness();
    openDay(h);
    h.hub.forModule('scanner').emit('watchlist.selected', {
      tradeDate: '2026-12-17',
      stage: 'PRE_OPEN',
      decidedAt: istAt('09:12:00'),
      selected: [INFY],
      candidates: [],
    });

    closeCandle(
      h,
      '11:00',
      { [TCS]: pullbackWindow(TCS), [INFY]: pullbackWindow(INFY, 1.3) },
      { quarter: true },
    );

    expect(h.ofType('signal.created').map((e) => e.payload.symbol)).toEqual([
      INFY,
    ]);
    expect(
      h
        .ofType('rule.evaluated')
        .filter((e) => e.payload.ts.getTime() === istAt('11:00:00').getTime())
        .map((e) => e.payload.symbol),
    ).toEqual([INFY]);
    expect(h.engine.isSelected(TCS)).toBe(false);
  });

  it('trades every watchlist stock until a selection arrives', () => {
    const h = harness();
    expect(h.engine.isSelected(TCS)).toBe(true);
    expect(h.engine.isSelected(INFY)).toBe(true);
  });

  it('ranks the batch by score and emits the best signal first', () => {
    const h = harness();
    openDay(h);

    closeCandle(
      h,
      '11:00',
      { [TCS]: pullbackWindow(TCS, 1.4), [INFY]: pullbackWindow(INFY, 2.0) },
      { quarter: true },
    );

    expect(h.ofType('signal.created').map((e) => e.payload.symbol)).toEqual([
      INFY,
      TCS,
    ]);
  });

  it('evaluates immediately once every symbol has reported, without waiting for the timer', () => {
    const h = harness();
    openDay(h);
    const before = h.ofType('rule.evaluated').length;

    closeCandle(
      h,
      '11:00',
      { [TCS]: pullbackWindow(TCS), [INFY]: pullbackWindow(INFY) },
      { quarter: true },
    );

    expect(h.ofType('rule.evaluated').length).toBe(before + 2);
  });

  it('evaluates what it has when a symbol is late, after the 2 s window', () => {
    const h = harness();
    openDay(h);
    h.history.bySymbol.set(TCS, pullbackWindow(TCS));
    h.clock.advanceTo(istAt('11:00:01'));
    h.emit(
      snap(INDEX, '11:00', '15m', {
        close: 24_100,
        open: 24_090,
        vwap: 24_050,
        ema9: 24_080,
        ema20: 24_020,
      }),
    );
    h.emit(snap(INDEX, '11:00', '5m', { close: 24_100, vwap: 24_050 }));
    h.emit(
      snap(TCS, '11:00', '15m', {
        close: 500.4,
        ema9: 499,
        ema20: 497.9,
        vwap: 498.2,
      }),
    );
    h.emit(pullbackWindow(TCS)[11]); // INFY never reports
    const before = h.ofType('signal.created').length;

    h.clock.advanceBy(1_999);
    expect(h.ofType('signal.created').length).toBe(before);
    h.clock.advanceBy(1);

    expect(h.ofType('signal.created').map((e) => e.payload.symbol)).toEqual([
      TCS,
    ]);
  });

  it('skips with "Nifty regime unavailable" until the first Nifty 15m candle', () => {
    const h = harness();
    h.hub
      .forModule('market-data')
      .emit('feed.health', { state: 'HEALTHY', staleSymbols: [] });
    h.levelsBus.emit('levels.ready', [
      levels({ symbol: INDEX }),
      levels({ symbol: TCS }),
    ]);
    h.history.bySymbol.set(TCS, pullbackWindow(TCS));
    h.clock.advanceTo(istAt('11:00:02'));

    h.emit(snap(INDEX, '11:00', '5m'));
    h.emit(pullbackWindow(TCS)[11]);
    h.clock.advanceBy(2_000);

    const evaluation = h
      .ofType('rule.evaluated')
      .find((e) => e.payload.symbol === TCS);
    expect(evaluation?.payload.reason).toBe('Nifty regime unavailable');
    expect(h.ofType('signal.created')).toHaveLength(0);
  });

  describe('state machine integration', () => {
    function signalled() {
      const h = harness({ stocks: [TCS] });
      openDay(h, [TCS]);
      closeCandle(
        h,
        '11:00',
        { [TCS]: pullbackWindow(TCS) },
        { quarter: true },
      );
      expect(h.engine.stateOf(TCS)?.state).toBe('SIGNALED');
      return h;
    }
    const nextCandleReason = (h: Harness, end: string, quarter = false) => {
      const window = pullbackWindow(TCS).map((c, i, all) => ({
        ...c,
        ts: new Date(
          istAt(`${end}:00`).getTime() - (all.length - 1 - i) * 5 * 60_000,
        ),
      }));
      closeCandle(h, end, { [TCS]: window }, { quarter });
      return h
        .ofType('rule.evaluated')
        .filter((e) => e.payload.symbol === TCS)
        .pop()?.payload;
    };

    it('does not evaluate a symbol that already has a live signal', () => {
      const h = signalled();

      expect(nextCandleReason(h, '11:05')?.reason).toBe(
        'symbol state SIGNALED',
      );
      expect(h.ofType('signal.created')).toHaveLength(1);
    });

    it('returns to IDLE on risk.rejected and may signal again', () => {
      const h = signalled();
      const signal = h.ofType('signal.created')[0].payload;

      h.risk.emit('risk.rejected', {
        signal,
        decision: {
          signalId: signal.id,
          approved: false,
          quantity: 0,
          checks: [],
          decidedAt: istAt('11:00:03'),
        },
      });

      expect(h.engine.stateOf(TCS)?.state).toBe('IDLE');
      expect(nextCandleReason(h, '11:05')?.outcome).toBe('SIGNAL');
    });

    it('returns to IDLE on signal.expired, found by signal id', () => {
      const h = signalled();
      const signal = h.ofType('signal.created')[0].payload;

      h.exec.emit('signal.expired', {
        signalId: signal.id,
        reason: 'validUntil passed',
      });

      expect(h.engine.stateOf(TCS)?.state).toBe('IDLE');
    });

    it('returns to IDLE when the entry order is cancelled or rejected', () => {
      const h = signalled();
      const order = {
        id: 'o1',
        signalId: 'sig-1',
        symbol: TCS,
        kind: 'ENTRY',
        status: 'REJECTED',
      } as Order;

      h.exec.emit('order.updated', order);

      expect(h.engine.stateOf(TCS)?.state).toBe('IDLE');
    });

    it('tracks the position: IN_POSITION, then COOLDOWN for 2 candles after a stop-out', () => {
      const h = signalled();
      const position = { symbol: TCS, exitReason: 'STOP' } as Position;

      h.exec.emit('position.opened', position);
      expect(h.engine.stateOf(TCS)?.state).toBe('IN_POSITION');
      expect(nextCandleReason(h, '11:05')?.reason).toBe(
        'symbol state IN_POSITION',
      );

      h.exec.emit('position.closed', position);
      expect(h.engine.stateOf(TCS)).toMatchObject({
        state: 'COOLDOWN',
        cooldownLeft: 2,
      });
      expect(nextCandleReason(h, '11:10')?.reason).toBe(
        'symbol state COOLDOWN',
      );
      // the second candle ends the cooldown (and F7's 2-candle window): trading resumes
      const after = nextCandleReason(h, '11:15', true);
      expect(after?.outcome).toBe('SIGNAL');
      expect(h.engine.stateOf(TCS)?.state).toBe('SIGNALED');
    });

    it('G6: stops signalling once the daily trade limit is reached', () => {
      const h = harness({ stocks: [TCS] });
      openDay(h, [TCS]);
      const opened = { symbol: 'NSE:OTHER' } as Position;
      for (let i = 0; i < 5; i += 1) h.exec.emit('position.opened', opened);

      closeCandle(
        h,
        '11:00',
        { [TCS]: pullbackWindow(TCS) },
        { quarter: true },
      );

      expect(h.ofType('signal.created')).toHaveLength(0);
      expect(h.ofType('rule.evaluated').pop()?.payload.reason).toBe(
        'gates failed: G6',
      );
    });
  });

  it('G1: a tripped kill switch stops all signals', () => {
    const h = harness({ stocks: [TCS] });
    openDay(h, [TCS]);
    h.risk.emit('killswitch.tripped', {
      reason: 'daily loss',
      at: istAt('10:50:00'),
    });

    closeCandle(h, '11:00', { [TCS]: pullbackWindow(TCS) }, { quarter: true });

    expect(h.ofType('signal.created')).toHaveLength(0);
    expect(h.ofType('rule.evaluated').pop()?.payload.reason).toBe(
      'gates failed: G1',
    );
  });

  it('G2: no signals while the feed is not HEALTHY', () => {
    const h = harness({ stocks: [TCS] });
    openDay(h, [TCS]);
    h.bus.emit('feed.health', { state: 'DEGRADED', staleSymbols: [TCS] });

    closeCandle(h, '11:00', { [TCS]: pullbackWindow(TCS) }, { quarter: true });

    expect(h.ofType('rule.evaluated').pop()?.payload.reason).toBe(
      'gates failed: G2',
    );
  });

  it('G8: a Nifty 15m shock pauses entries for 15 minutes', () => {
    const h = harness({ stocks: [TCS] });
    openDay(h, [TCS]);
    h.clock.advanceTo(istAt('11:00:02'));
    h.history.bySymbol.set(TCS, pullbackWindow(TCS));
    // 15m candle moves +1.6%
    h.emit(
      snap(INDEX, '11:00', '15m', {
        open: 24_000,
        close: 24_384,
        vwap: 24_050,
        ema9: 24_080,
        ema20: 24_020,
      }),
    );
    h.emit(snap(INDEX, '11:00', '5m', { close: 24_384, vwap: 24_050 }));
    h.emit(
      snap(TCS, '11:00', '15m', {
        close: 500.4,
        ema9: 499,
        ema20: 497.9,
        vwap: 498.2,
      }),
    );
    h.emit(pullbackWindow(TCS)[11]);

    expect(h.ofType('rule.evaluated').pop()?.payload.reason).toBe(
      'gates failed: G8',
    );
    expect(h.ofType('signal.created')).toHaveLength(0);
  });

  it('skips a dirty snapshot, and never evaluates late (older) snapshots again', () => {
    const h = harness({ stocks: [TCS] });
    openDay(h, [TCS]);
    const dirty = pullbackWindow(TCS).map((c, i, all) =>
      i === all.length - 1 ? { ...c, dirty: true } : c,
    );

    closeCandle(h, '11:00', { [TCS]: dirty }, { quarter: true });
    const evaluations = h.ofType('rule.evaluated').length;
    expect(h.ofType('rule.evaluated').pop()?.payload.reason).toBe(
      'dirty snapshot, evaluation skipped',
    );

    // the repaired, clean snapshot of the same candle is re-emitted by Indicators
    h.emit(pullbackWindow(TCS)[11]);
    h.clock.advanceBy(5_000);

    expect(h.ofType('rule.evaluated').length).toBe(evaluations);
    expect(h.ofType('signal.created')).toHaveLength(0);
  });

  it('disables a symbol without levels: no evaluation, no signal', () => {
    const h = harness({ stocks: [TCS, INFY] });
    h.hub
      .forModule('market-data')
      .emit('feed.health', { state: 'HEALTHY', staleSymbols: [] });
    h.levelsBus.emit('levels.ready', [
      levels({ symbol: INDEX, pdc: 24_000 }),
      levels({ symbol: TCS }),
    ]);

    expect(h.engine.stateOf(INFY)).toMatchObject({
      state: 'DISABLED',
      reason: 'missing levels',
    });
    expect(h.engine.stateOf(TCS)?.state).toBe('IDLE');
  });

  it('is deterministic: the same event stream yields identical output', () => {
    const run = () => {
      const h = harness();
      openDay(h);
      closeCandle(
        h,
        '11:00',
        { [TCS]: pullbackWindow(TCS), [INFY]: pullbackWindow(INFY, 1.8) },
        { quarter: true },
      );
      return JSON.stringify(
        h.events
          .filter((e) =>
            ['signal.created', 'rule.evaluated', 'regime.updated'].includes(
              e.type,
            ),
          )
          .map((e) => e.payload),
      );
    };

    expect(run()).toBe(run());
  });
});

describe('practice mode', () => {
  const PRACTICE: RulesConfig = {
    ...rules,
    practice: { ...rules.practice, enabled: true },
  };
  /** Quiet from 09:15 to 10:55, then an 11:00 close above the first 30 minutes. */
  const window = (symbol: string, last: number): IndicatorSnapshot[] =>
    Array.from({ length: 21 }, (_, i) =>
      snap(symbol, '09:20', '5m', {
        ts: new Date(istAt('09:20:00').getTime() + i * 300_000),
        ...(i === 20 ? { close: last, high: Math.max(501, last) } : {}),
      }),
    );
  const day = (config?: RulesConfig) => {
    const h = harness({ stocks: [TCS], ...(config ? { config } : {}) });
    openDay(h, [TCS]);
    h.history.bySymbol.set(
      INDEX,
      window(INDEX, 0).map((s) => ({ ...s, open: 24_050, close: 24_080 })),
    );
    closeCandle(h, '11:00', { [TCS]: window(TCS, 502) }, { quarter: true });
    return h;
  };

  it('is off by default', () => {
    expect(day().ofType('signal.created')).toHaveLength(0);
  });

  it('trades on its own row, and once per stock per day', () => {
    const h = day(PRACTICE);

    expect(h.ofType('signal.created').map((e) => e.payload)).toMatchObject([
      { symbol: TCS, side: 'BUY', setup: 'PRACTICE_ORB' },
    ]);
    const rows = h
      .ofType('rule.evaluated')
      .map((e) => e.payload)
      .filter((e) => e.ts.getTime() === istAt('11:00:00').getTime());
    expect(rows.map((r) => r.outcome)).toEqual(['SKIPPED', 'SIGNAL']);

    const { id } = h.ofType('signal.created')[0].payload;
    h.exec.emit('signal.expired', { signalId: id, reason: 'expired' });
    closeCandle(h, '11:15', { [TCS]: window(TCS, 503) }, { quarter: true });
    expect(h.ofType('signal.created')).toHaveLength(1);
  });
});

describe('ranking during the day', () => {
  const ranking = (top = 1): RulesConfig => ({
    ...rules,
    dayRank: { ...rules.dayRank, enabled: true, top },
  });
  const DAY_RANK = (h: Harness, symbol: string) =>
    h
      .ofType('rule.evaluated')
      .filter((e) => e.payload.symbol === symbol)
      .at(-1)
      ?.payload.results.find((r) => r.id === 'DAY_RANK');
  const both = { [TCS]: pullbackWindow(TCS), [INFY]: pullbackWindow(INFY) };

  it('is off by default: every signal stays and nothing is ranked', () => {
    const h = harness();
    openDay(h);
    closeCandle(h, '11:00', both, { quarter: true });
    expect(h.ofType('signal.created')).toHaveLength(2);
    expect(DAY_RANK(h, TCS)).toBeUndefined();
  });

  it('lets only the best-ranked stock trade', () => {
    const h = harness({ config: ranking() });
    openDay(h, [TCS, INFY], { [TCS]: 15, [INFY]: 5 });
    closeCandle(h, '11:00', both, { quarter: true });
    expect(h.ofType('signal.created').map((e) => e.payload.symbol)).toEqual([
      TCS,
    ]);
    expect(DAY_RANK(h, INFY)?.passed).toBe(false);
  });

  it('ranks again only every 30 minutes', () => {
    const h = harness({ config: ranking() });
    openDay(h, [TCS, INFY], { [TCS]: 15, [INFY]: 5 }); // ranked at 10:45
    h.levelsBus.emit('levels.ready', [
      levels({ symbol: TCS, atrDaily: 5 }),
      levels({ symbol: INFY, atrDaily: 15 }),
    ]);
    const internals = h.engine as unknown as {
      dayRanks: ReadonlyMap<string, { rank: number }>;
    };
    const at = (end: string) => ({
      [TCS]: [snap(TCS, end)],
      [INFY]: [snap(INFY, end)],
    });
    const first = () =>
      [...internals.dayRanks].find(([, p]) => p.rank === 1)?.[0];
    expect(first()).toBe(TCS);
    closeCandle(h, '10:50', at('10:50'));
    expect(first()).toBe(TCS);
    closeCandle(h, '11:15', at('11:15'), { quarter: true });
    expect(first()).toBe(INFY);
  });
});

describe('morning plan', () => {
  const stocks = ['NSE:A', 'NSE:B', 'NSE:C'];
  const config: RulesConfig = {
    ...rules,
    morningPlan: { ...rules.morningPlan, enabled: true, maxTrades: 1 },
  };
  const time = (i: number) =>
    new Date(istAt('09:20:00').getTime() + i * 5 * 60_000);

  /** Feeds 5m candles from 09:15; each stock's closes, the Nifty rising. */
  function day(
    closes: Record<string, number[]>,
    volumes: number[] = [],
    used: RulesConfig = config,
    moves: number[] = [],
  ) {
    const h = harness({ stocks, config: used });
    h.hub
      .forModule('market-data')
      .emit('feed.health', { state: 'HEALTHY', staleSymbols: [] });
    h.levelsBus.emit('levels.ready', [
      levels({ symbol: INDEX, pdc: 24_000 }),
      ...stocks.map((symbol, k) =>
        levels({
          symbol,
          pdh: 505,
          pdl: 490,
          pdc: 500,
          atrDaily: moves[k] ?? 20,
        }),
      ),
    ]);
    const length = closes[stocks[0]].length;
    for (let i = 0; i < length; i += 1) {
      h.clock.advanceTo(new Date(time(i).getTime() + 1000));
      const nifty = { open: 24_100 + i, close: 24_110 + i, vwap: 24_050 };
      const batch = [
        snap(INDEX, '09:20', '5m', { ts: time(i), ...nifty }),
        ...stocks.map((symbol, k) =>
          snap(symbol, '09:20', '5m', {
            ts: time(i),
            open: closes[symbol][i - 1] ?? closes[symbol][i],
            close: closes[symbol][i],
            high: closes[symbol][i],
            low: closes[symbol][i],
            volRatioTod: volumes[k] ?? 2,
            volTodSessions: 10,
          }),
        ),
      ];
      for (const s of batch) {
        h.history.bySymbol.set(s.symbol, [
          ...(h.history.bySymbol.get(s.symbol) ?? []),
          s,
        ]);
      }
      if ((i + 1) % 3 === 0) {
        for (const symbol of [INDEX, ...stocks]) {
          h.emit(
            snap(symbol, '09:20', '15m', {
              ts: time(i),
              ...(symbol === INDEX
                ? { ...nifty, ema9: 24_090, ema20: 24_050 }
                : {}),
            }),
          );
        }
      }
      batch.forEach((s) => h.emit(s));
    }
    return h;
  }
  const quiet = [500, 501, 502, 503, 503, 503];
  const taken = (h: Harness) =>
    h.ofType('signal.created').map((e) => e.payload.symbol);

  it('publishes the list before the open and again at 09:30', () => {
    const h = day({
      'NSE:A': [500, 507, 502],
      'NSE:B': quiet.slice(0, 3),
      'NSE:C': quiet.slice(0, 3),
    });
    const [first, second] = h.ofType('plan.ready').map((e) => e.payload);
    expect(first.stage).toBe('BEFORE_OPEN');
    expect(first.plans.map((p) => p.sides[0].level)).toEqual([505, 505, 505]);
    expect(second.stage).toBe('OPENING_RANGE');
    expect(second.plans.map((p) => p.sides[0].level)).toEqual([507, 505, 505]);
    expect(h.ofType('plan.ready')).toHaveLength(2);
  });

  it('takes the first to break; a later one finds the limit used', () => {
    const h = day({
      'NSE:A': [500, 501, 502, 503, 503, 506],
      'NSE:B': quiet,
      'NSE:C': [500, 501, 502, 503, 506, 507],
    });
    expect(taken(h)).toEqual(['NSE:C']);
    expect(
      h
        .ofType('rule.evaluated')
        .map((e) => e.payload)
        .filter((e) => e.reason?.includes('MP_LIMIT'))
        .map((e) => e.symbol),
    ).toEqual(['NSE:A']);
  });

  it('takes the strongest volume when several break in the same candle', () => {
    const break505 = [500, 501, 502, 503, 503, 506];
    const h = day(
      { 'NSE:A': break505, 'NSE:B': break505, 'NSE:C': break505 },
      [2, 4, 3],
    );
    expect(taken(h)).toEqual(['NSE:B']);
  });

  describe('with the ranked table on', () => {
    const ranked: RulesConfig = {
      ...config,
      planRank: { ...rules.planRank, enabled: true },
    };
    const break505 = [500, 501, 502, 503, 503, 506];

    it('publishes the table and trades the pick, not a stronger reserve', () => {
      const h = day(
        { 'NSE:A': break505, 'NSE:B': break505, 'NSE:C': break505 },
        [2, 9, 3],
        ranked,
        [20, 21, 24],
      );
      const [first] = h.ofType('plan.ready').map((e) => e.payload);
      expect(first.plans.map((p) => [p.symbol, p.rank?.verdict])).toEqual([
        ['NSE:C', 'PICK'],
        ['NSE:B', 'RESERVE'],
        ['NSE:A', 'RESERVE'],
      ]);
      expect(taken(h)).toEqual(['NSE:C']);
      // One pick gets the whole budget, up to the cap of risk.ts.
      expect(h.ofType('signal.created')[0].payload.sizeMultiplier).toBe(1);
    });

    it('hands the place on when the pick has no plan', () => {
      const h = day(
        { 'NSE:A': quiet, 'NSE:B': break505, 'NSE:C': break505 },
        [],
        ranked,
        [20, 21, 40], // C moves too much: its stop would be too wide.
      );
      expect(taken(h)).toEqual(['NSE:B']);
    });
  });

  it('gives the place back when an entry is rejected', () => {
    const h = day({
      'NSE:A': [500, 501, 502, 503, 503, 503],
      'NSE:B': quiet,
      'NSE:C': [500, 501, 502, 503, 506, 507],
    });
    expect(h.engine.stateOf('NSE:C')?.state).toBe('SIGNALED');
    const [created] = h.ofType('signal.created');
    h.risk.emit('risk.rejected', {
      signal: created.payload,
      decision: { approved: false },
    } as never);
    expect(h.engine.stateOf('NSE:C')?.state).not.toBe('SIGNALED');
  });

  it('publishes nothing while it is off', () => {
    const h = harness();
    openDay(h);
    expect(h.ofType('plan.ready')).toEqual([]);
  });
});
