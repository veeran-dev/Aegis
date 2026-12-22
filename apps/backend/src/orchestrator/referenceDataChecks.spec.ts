import { InProcessBus } from '../bus/inProcessBus';
import { SimClock } from '../clock/simClock';
import type { ReferenceData } from '../config/referenceData';
import { RecordingLogger } from '../../test/mocks/memoryEventStore';
import { checkReferenceData } from './referenceDataChecks';

const current: ReferenceData = {
  sectors: { 'NSE:TCS': 'IT' },
  groups: {},
  events: [{ name: 'Policy', at: '2026-12-18T10:00:00+05:30', scope: 'ALL' }],
  asmGsm: { asOf: '2026-12-16', symbols: [] },
};

function run(
  data: ReferenceData,
  at = '2026-12-17T10:00:00+05:30',
  previous: string | undefined = '2026-12-16',
) {
  const clock = new SimClock(new Date(at));
  const logger = new RecordingLogger();
  const hub = new InProcessBus(clock, 'paper', logger);
  const bus = hub.forModule('orchestrator');
  const alerts: string[] = [];
  bus.on('system.alert', (event) => {
    if (event.payload.level === 'warn') alerts.push(event.payload.message);
  });
  checkReferenceData(data, ['NSE:TCS'], clock, logger, bus, previous);
  return {
    alerts,
    warnings: logger.lines.filter((line) => line.level === 'warn'),
  };
}

describe('reference data startup checks', () => {
  it('accepts a complete and current snapshot', () => {
    expect(run(current).alerts).toEqual([]);
  });

  it('logs and emits each missing or stale condition', () => {
    const result = run({
      sectors: {},
      groups: {},
      events: [
        { name: 'Results', at: '2026-12-18T10:00:00+05:30', scope: 'NSE:TCS' },
      ],
      asmGsm: { asOf: '2026-12-15', symbols: [] },
    });
    expect(result.alerts).toHaveLength(3);
    expect(result.alerts).toEqual([
      expect.stringContaining('Missing sector'),
      expect.stringContaining('ASM/GSM'),
      expect.stringContaining('No ALL-scope'),
    ]);
    expect(result.warnings.map((line) => line.message)).toEqual(result.alerts);
  });

  it('uses the last exchange session across holidays, not the last weekday', () => {
    expect(
      run(
        { ...current, asmGsm: { asOf: '2026-12-14', symbols: [] } },
        '2026-12-17T10:00:00+05:30',
        '2026-12-14',
      ).alerts,
    ).toEqual([]);
  });

  it('flags future-dated surveillance files', () => {
    expect(
      run({ ...current, asmGsm: { asOf: '2026-12-18', symbols: [] } }).alerts,
    ).toEqual([expect.stringContaining('future-dated')]);
  });

  it('uses the previous IST weekday conservatively when history is unavailable', () => {
    const clock = new SimClock(new Date('2026-12-20T19:00:00Z'));
    const logger = new RecordingLogger();
    const hub = new InProcessBus(clock, 'paper', logger);
    checkReferenceData(
      {
        sectors: { 'NSE:TCS': 'IT' },
        groups: {},
        events: [{ name: 'Policy', at: '2026-12-22T10:00:00+05:30' }],
        asmGsm: { asOf: '2026-12-18', symbols: [] },
      },
      ['NSE:TCS'],
      clock,
      logger,
      hub.forModule('orchestrator'),
      undefined,
    );
    expect(logger.lines.map((line) => line.message)).toEqual([
      expect.stringContaining('Previous trading day unavailable'),
    ]);
  });

  it.each([
    ['2027-01-16T10:00:00+05:30', false],
    ['2027-01-16T10:00:01+05:30', true],
    ['2026-12-17T09:59:59+05:30', true],
  ])('checks the 30-day event window at %s', (at, warns) => {
    const alerts = run({ ...current, events: [{ name: 'Policy', at }] }).alerts;
    expect(alerts.some((message) => message.includes('No ALL-scope'))).toBe(
      warns,
    );
  });
});
