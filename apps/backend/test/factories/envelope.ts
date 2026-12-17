import type { TypedEnvelope } from '../../src/bus/envelope';

let sequence = 0;

/** Deterministic, valid UUID-shaped id (v7 layout) for test envelopes. */
function nextId(): string {
  sequence += 1;
  return `00000000-0000-7000-8000-${String(sequence).padStart(12, '0')}`;
}

export function alertEnvelope(
  overrides: Partial<TypedEnvelope<'system.alert'>> = {},
): TypedEnvelope<'system.alert'> {
  return {
    id: nextId(),
    type: 'system.alert',
    ts: '2026-12-17T09:15:00.000+05:30',
    source: 'orchestrator',
    mode: 'paper',
    payload: { level: 'info', message: 'test' },
    ...overrides,
  };
}
