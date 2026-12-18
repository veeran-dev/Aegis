export type SymbolState =
  | 'IDLE'
  | 'SIGNALED'
  | 'IN_POSITION'
  | 'COOLDOWN'
  | 'DISABLED';

export interface SymbolMachine {
  state: SymbolState;
  /** Candles left before COOLDOWN returns to IDLE. */
  cooldownLeft: number;
  /** Why the symbol is DISABLED. */
  reason?: string;
}

export type MachineEvent =
  | { type: 'SIGNAL_CREATED' }
  | { type: 'RISK_REJECTED' }
  | { type: 'SIGNAL_EXPIRED' }
  | { type: 'ENTRY_FAILED' }
  | { type: 'POSITION_OPENED' }
  | { type: 'POSITION_CLOSED'; cooldownCandles: number }
  | { type: 'CANDLE_CLOSED' }
  | { type: 'DISABLE'; reason: string }
  | { type: 'ENABLE' };

export const initialMachine = (): SymbolMachine => ({
  state: 'IDLE',
  cooldownLeft: 0,
});

/**
 * Per-symbol state machine:
 *
 *   IDLE --signal--> SIGNALED --fill--> IN_POSITION --closed--> COOLDOWN --N candles--> IDLE
 *     ^                  |
 *     +-- risk.rejected / signal.expired / entry order cancelled
 *
 * DISABLED (missing levels, excluded for the day) only ends with ENABLE.
 * Events that make no sense in the current state are ignored.
 */
export function transition(
  machine: SymbolMachine,
  event: MachineEvent,
): SymbolMachine {
  const { state } = machine;
  if (event.type === 'DISABLE') {
    return { state: 'DISABLED', cooldownLeft: 0, reason: event.reason };
  }
  if (state === 'DISABLED') {
    return event.type === 'ENABLE' ? initialMachine() : machine;
  }

  switch (event.type) {
    case 'SIGNAL_CREATED':
      return state === 'IDLE'
        ? { state: 'SIGNALED', cooldownLeft: 0 }
        : machine;
    case 'RISK_REJECTED':
    case 'SIGNAL_EXPIRED':
    case 'ENTRY_FAILED':
      return state === 'SIGNALED' ? initialMachine() : machine;
    case 'POSITION_OPENED':
      return { state: 'IN_POSITION', cooldownLeft: 0 };
    case 'POSITION_CLOSED':
      if (state !== 'IN_POSITION') return machine;
      return event.cooldownCandles > 0
        ? { state: 'COOLDOWN', cooldownLeft: event.cooldownCandles }
        : initialMachine();
    case 'CANDLE_CLOSED': {
      if (state !== 'COOLDOWN') return machine;
      const left = machine.cooldownLeft - 1;
      return left > 0
        ? { state: 'COOLDOWN', cooldownLeft: left }
        : initialMachine();
    }
    case 'ENABLE':
      return machine;
  }
}
