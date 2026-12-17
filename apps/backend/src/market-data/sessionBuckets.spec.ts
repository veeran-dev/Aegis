import { bucketStartFor, sessionFor } from './sessionBuckets';

const at = (iso: string) => new Date(iso);

describe('sessionBuckets', () => {
  it('computes the IST session for a UTC instant on the same IST day', () => {
    const { open, close } = sessionFor(at('2026-12-17T10:00:00.000Z'));

    expect(open.toISOString()).toBe('2026-12-17T03:45:00.000Z'); // 09:15 IST
    expect(close.toISOString()).toBe('2026-12-17T10:00:00.000Z'); // 15:30 IST
  });

  it.each([
    ['09:15:00', '09:15'],
    ['09:19:59', '09:15'],
    ['09:20:00', '09:20'],
    ['12:07:30', '12:05'],
    ['15:25:00', '15:25'],
    ['15:29:59', '15:25'],
  ])('aligns %s IST to the %s bucket', (time, expected) => {
    const ts = at(`2026-12-17T${time}.000+05:30`);

    const bucket = bucketStartFor(ts, 5);

    expect(bucket?.toISOString()).toBe(
      at(`2026-12-17T${expected}:00.000+05:30`).toISOString(),
    );
  });

  it('returns null before the open and from the close onwards', () => {
    expect(bucketStartFor(at('2026-12-17T09:14:59.999+05:30'), 5)).toBeNull();
    expect(bucketStartFor(at('2026-12-17T15:30:00.000+05:30'), 5)).toBeNull();
  });

  it('aligns 15-minute buckets to 09:15', () => {
    expect(
      bucketStartFor(at('2026-12-17T09:29:59.000+05:30'), 15)?.toISOString(),
    ).toBe(at('2026-12-17T09:15:00.000+05:30').toISOString());
    expect(
      bucketStartFor(at('2026-12-17T09:30:00.000+05:30'), 15)?.toISOString(),
    ).toBe(at('2026-12-17T09:30:00.000+05:30').toISOString());
  });
});
