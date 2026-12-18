import {
  initialMachine,
  transition,
  type MachineEvent,
  type SymbolMachine,
} from './stateMachine';

const idle = initialMachine();
const signaled: SymbolMachine = { state: 'SIGNALED', cooldownLeft: 0 };
const inPosition: SymbolMachine = { state: 'IN_POSITION', cooldownLeft: 0 };
const cooldown = (left: number): SymbolMachine => ({
  state: 'COOLDOWN',
  cooldownLeft: left,
});
const disabled: SymbolMachine = {
  state: 'DISABLED',
  cooldownLeft: 0,
  reason: 'missing levels',
};

describe('symbol state machine', () => {
  it.each<[string, SymbolMachine, MachineEvent, SymbolMachine]>([
    ['IDLE + signal -> SIGNALED', idle, { type: 'SIGNAL_CREATED' }, signaled],
    [
      'SIGNALED + risk.rejected -> IDLE',
      signaled,
      { type: 'RISK_REJECTED' },
      idle,
    ],
    [
      'SIGNALED + signal.expired -> IDLE',
      signaled,
      { type: 'SIGNAL_EXPIRED' },
      idle,
    ],
    [
      'SIGNALED + entry cancelled -> IDLE',
      signaled,
      { type: 'ENTRY_FAILED' },
      idle,
    ],
    [
      'SIGNALED + position opened -> IN_POSITION',
      signaled,
      { type: 'POSITION_OPENED' },
      inPosition,
    ],
    [
      'IN_POSITION + closed -> COOLDOWN(2)',
      inPosition,
      { type: 'POSITION_CLOSED', cooldownCandles: 2 },
      cooldown(2),
    ],
    [
      'IN_POSITION + closed with no cooldown -> IDLE',
      inPosition,
      { type: 'POSITION_CLOSED', cooldownCandles: 0 },
      idle,
    ],
    [
      'COOLDOWN(2) + candle -> COOLDOWN(1)',
      cooldown(2),
      { type: 'CANDLE_CLOSED' },
      cooldown(1),
    ],
    [
      'COOLDOWN(1) + candle -> IDLE',
      cooldown(1),
      { type: 'CANDLE_CLOSED' },
      idle,
    ],
  ])('%s', (_name, from, event, expected) => {
    expect(transition(from, event)).toEqual(expected);
  });

  it.each<[string, SymbolMachine, MachineEvent]>([
    ['a second signal while SIGNALED', signaled, { type: 'SIGNAL_CREATED' }],
    ['a signal while IN_POSITION', inPosition, { type: 'SIGNAL_CREATED' }],
    ['risk.rejected while IDLE', idle, { type: 'RISK_REJECTED' }],
    ['risk.rejected while IN_POSITION', inPosition, { type: 'RISK_REJECTED' }],
    [
      'a close while IDLE',
      idle,
      { type: 'POSITION_CLOSED', cooldownCandles: 2 },
    ],
    ['a candle while IDLE', idle, { type: 'CANDLE_CLOSED' }],
    ['a candle while IN_POSITION', inPosition, { type: 'CANDLE_CLOSED' }],
    ['a signal while COOLDOWN', cooldown(2), { type: 'SIGNAL_CREATED' }],
  ])('ignores %s', (_name, from, event) => {
    expect(transition(from, event)).toBe(from);
  });

  it('DISABLED ignores everything except ENABLE', () => {
    expect(transition(disabled, { type: 'SIGNAL_CREATED' })).toBe(disabled);
    expect(transition(disabled, { type: 'POSITION_OPENED' })).toBe(disabled);
    expect(transition(disabled, { type: 'CANDLE_CLOSED' })).toBe(disabled);
    expect(transition(disabled, { type: 'ENABLE' })).toEqual(idle);
  });

  it('any state can be DISABLED with a reason', () => {
    expect(
      transition(inPosition, { type: 'DISABLE', reason: 'dirty data' }),
    ).toEqual({
      state: 'DISABLED',
      cooldownLeft: 0,
      reason: 'dirty data',
    });
  });

  it('a position opened outside a signal (manual trade) still blocks new signals', () => {
    expect(transition(idle, { type: 'POSITION_OPENED' })).toEqual(inPosition);
  });
});
