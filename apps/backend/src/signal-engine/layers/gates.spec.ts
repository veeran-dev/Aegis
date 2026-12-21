import { ConfigEventCalendar } from '../staticInputs';
import type { ScheduledEvent } from '../../config/referenceData';
import { istAt } from '../../../test/factories/signals';
import { evaluateGates, isNiftyShock, type GateInput } from './gates';

function gateInput(overrides: Partial<GateInput> = {}): GateInput {
  return {
    now: istAt('10:00:00'),
    killSwitch: false,
    feed: 'HEALTHY',
    tradesToday: 0,
    maxTradesPerDay: 5,
    upcomingEvent: undefined,
    niftyChange15mPct: 0.2,
    niftyShockActive: false,
    ...overrides,
  };
}

const failedIds = (input: GateInput) =>
  evaluateGates(input)
    .results.filter((r) => r.required && !r.passed)
    .map((r) => r.id);

describe('Layer 0: global gates', () => {
  it('passes on a normal mid-morning candle and reports all eight gates', () => {
    const outcome = evaluateGates(gateInput());

    expect(outcome.ok).toBe(true);
    expect(outcome.results.map((r) => r.id)).toEqual([
      'G1',
      'G2',
      'G3',
      'G4',
      'G5',
      'G6',
      'G7',
      'G8',
    ]);
  });

  it('G1: a tripped kill switch blocks', () => {
    expect(failedIds(gateInput({ killSwitch: true }))).toEqual(['G1']);
  });

  it.each(['DEGRADED', 'DOWN', undefined] as const)(
    'G2: a feed that is %s blocks',
    (feed) => {
      expect(failedIds(gateInput({ feed }))).toEqual(['G2']);
    },
  );

  it.each([
    ['09:29:59', true],
    ['09:30:00', false],
  ])('G3 boundary: candle ending %s is blocked=%s', (time, blocked) => {
    expect(failedIds(gateInput({ now: istAt(time) })).includes('G3')).toBe(
      blocked,
    );
  });

  it.each([
    ['14:44:59', false],
    ['14:45:00', true],
  ])('G4 boundary: candle ending %s is blocked=%s', (time, blocked) => {
    expect(failedIds(gateInput({ now: istAt(time) })).includes('G4')).toBe(
      blocked,
    );
  });

  it.each([
    ['11:59:59', false],
    ['12:00:00', true],
    ['12:55:00', true],
    ['13:00:00', false],
  ])(
    'G5: candle ending %s is in the lunch window=%s (never blocks by itself)',
    (time, lunch) => {
      const outcome = evaluateGates(gateInput({ now: istAt(time) }));

      expect(outcome.lunch).toBe(lunch);
      expect(outcome.ok).toBe(true);
    },
  );

  it.each([
    [4, false],
    [5, true],
    [6, true],
  ])('G6 boundary: %s trades of 5 is blocked=%s', (tradesToday, blocked) => {
    expect(failedIds(gateInput({ tradesToday })).includes('G6')).toBe(blocked);
  });

  it('G7: a scheduled event within 15 minutes blocks', () => {
    const upcomingEvent: ScheduledEvent = {
      name: 'RBI policy',
      at: '2026-12-17T10:10:00+05:30',
    };

    expect(failedIds(gateInput({ upcomingEvent }))).toEqual(['G7']);
  });

  it('G8: an active Nifty shock pause blocks', () => {
    expect(failedIds(gateInput({ niftyShockActive: true }))).toEqual(['G8']);
  });

  it('collects every failing gate for the log', () => {
    expect(
      failedIds(gateInput({ killSwitch: true, feed: 'DOWN', tradesToday: 9 })),
    ).toEqual(['G1', 'G2', 'G6']);
  });
});

describe('isNiftyShock (G8 trigger)', () => {
  it.each([
    [1.5, false],
    [1.51, true],
    [-1.51, true],
    [-1.5, false],
  ])('15m change %s%% is a shock=%s', (change, shock) => {
    expect(isNiftyShock(change)).toBe(shock);
  });
});

describe('ConfigEventCalendar (G7 input)', () => {
  const calendar = new ConfigEventCalendar({
    events: [{ name: 'Budget speech', at: '2026-12-17T11:00:00+05:30' }],
  });

  it('finds an event that starts within the window, inclusive at both ends', () => {
    expect(calendar.eventWithin(istAt('10:45:00'), 15, 'NSE:TCS')?.name).toBe(
      'Budget speech',
    );
    expect(calendar.eventWithin(istAt('11:00:00'), 15, 'NSE:TCS')?.name).toBe(
      'Budget speech',
    );
    expect(
      calendar.eventWithin(istAt('10:44:59'), 15, 'NSE:TCS'),
    ).toBeUndefined();
    expect(
      calendar.eventWithin(istAt('11:00:01'), 15, 'NSE:TCS'),
    ).toBeUndefined();
  });

  it.each([
    ['ALL', 'NSE:INFY', '10:45:00', true],
    ['NSE:TCS', 'NSE:TCS', '10:45:00', true],
    ['NSE:TCS', 'NSE:INFY', '10:45:00', false],
    ['NSE:TCS', 'NSE:TCS', '10:44:59', false],
    ['ALL', 'NSE:INFY', '11:00:01', false],
  ])('G7 scope %s for %s at %s blocks=%s', (scope, symbol, time, blocked) => {
    const scoped = new ConfigEventCalendar({
      events: [{ name: 'Event', at: '2026-12-17T11:00:00+05:30', scope }],
    });
    const upcomingEvent = scoped.eventWithin(istAt(time), 15, symbol);
    expect(failedIds(gateInput({ upcomingEvent })).includes('G7')).toBe(
      blocked,
    );
  });
});
