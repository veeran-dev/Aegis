import { InProcessBus } from '../bus/inProcessBus';
import { SimClock } from '../clock/simClock';
import { RecordingLogger } from '../../test/mocks/memoryEventStore';
import { riskSignal } from '../../test/factories/risk';
import { candle5m } from '../../test/factories/candle';
import { tick } from '../../test/factories/tick';
import { attachFlowTracer } from './flowTracer';

function setup(tickSampleEvery?: number) {
  const clock = new SimClock(new Date('2026-12-17T10:00:00.000+05:30'));
  const busLogger = new RecordingLogger();
  const bus = new InProcessBus(clock, 'replay', busLogger);
  const logger = new RecordingLogger();
  attachFlowTracer(bus, logger, { tickSampleEvery });
  return { bus, logger };
}

describe('attachFlowTracer', () => {
  it('logs decisions at info with the correlation id', () => {
    const { bus, logger } = setup();
    const signal = riskSignal({ id: 'sig-1' });
    bus.forModule('signal-engine').emit('signal.created', signal, {
      correlationId: 'sig-1',
    });
    bus.forModule('risk-manager').emit(
      'risk.rejected',
      {
        signal,
        decision: {
          signalId: 'sig-1',
          approved: false,
          quantity: 0,
          checks: [
            { id: 'COST_TO_RISK', passed: false, detail: '0.27R <= 0.15R' },
            { id: 'MARGIN', passed: true, detail: 'ok' },
          ],
          decidedAt: new Date('2026-12-17T10:00:00.000+05:30'),
        },
      },
      { correlationId: 'sig-1' },
    );
    expect(logger.lines.map((l) => [l.level, l.message])).toEqual([
      ['info', expect.stringContaining('[flow] signal.created: NSE:TCS')],
      ['info', expect.stringContaining('failed COST_TO_RISK')],
    ]);
    expect(logger.lines[1].fields).toMatchObject({
      correlationId: 'sig-1',
      source: 'risk-manager',
      checks: ['COST_TO_RISK FAIL: 0.27R <= 0.15R', 'MARGIN PASS: ok'],
    });
  });

  it('logs data flow at debug and marks dirty candles', () => {
    const { bus, logger } = setup();
    bus
      .forModule('market-data')
      .emit('candle.closed', candle5m('10:00', { dirty: true }));
    expect(logger.lines).toEqual([
      expect.objectContaining({
        level: 'debug',
        message: expect.stringMatching(
          /candle\.closed: NSE:TCS 5m 10:00:00 O100 H101 L99 C100 V10 DIRTY$/,
        ),
      }),
    ]);
  });

  it('maps alert levels', () => {
    const { bus, logger } = setup();
    const orchestrator = bus.forModule('orchestrator');
    orchestrator.emit('system.alert', { level: 'critical', message: 'a' });
    orchestrator.emit('system.alert', { level: 'warn', message: 'b' });
    orchestrator.emit('system.alert', { level: 'info', message: 'c' });
    expect(logger.lines.map((l) => l.level)).toEqual(['error', 'warn', 'info']);
  });

  it('skips ticks unless sampled', () => {
    const quiet = setup();
    quiet.bus.forModule('market-data').emit('tick', tick('10:00:00'));
    expect(quiet.logger.lines).toHaveLength(0);

    const sampled = setup(2);
    for (let i = 0; i < 4; i += 1) {
      sampled.bus.forModule('market-data').emit('tick', tick('10:00:00'));
    }
    expect(sampled.logger.lines).toHaveLength(2);
  });
});
