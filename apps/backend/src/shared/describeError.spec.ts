import { describeError } from './describeError';

describe('describeError', () => {
  it('uses the Error message', () => {
    expect(describeError(new Error('kite down'))).toBe('kite down');
  });

  it('falls back to the Error name for an empty message', () => {
    expect(describeError(new TypeError(''))).toBe('TypeError');
  });

  it('formats Kite error objects with their type', () => {
    expect(
      describeError({ error_type: 'NetworkException', message: 'timeout' }),
    ).toBe('NetworkException: timeout');
    expect(describeError({ message: 'Too many requests' })).toBe(
      'Too many requests',
    );
  });

  it('serialises objects without a string message instead of [object Object]', () => {
    expect(describeError({ status: 'error', data: { code: 429 } })).toBe(
      '{"status":"error","data":{"code":429}}',
    );
  });

  it('truncates long serialisations to 300 characters', () => {
    expect(describeError({ data: 'x'.repeat(1000) })).toHaveLength(300);
  });

  it('handles empty and circular objects', () => {
    expect(describeError({})).toBe('unknown error object');
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(describeError(circular)).toBe('unknown error object');
  });

  it('passes strings and primitives through', () => {
    expect(describeError('connection closed')).toBe('connection closed');
    expect(describeError(42)).toBe('42');
    expect(describeError(undefined)).toBe('undefined');
  });
});
