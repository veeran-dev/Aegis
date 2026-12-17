import { tick } from '../../test/factories/tick';
import { TickCleaner } from './tickCleaner';

describe('TickCleaner', () => {
  it('uses the first tick only as the volume baseline', () => {
    const cleaner = new TickCleaner();

    const result = cleaner.clean(tick('09:15:01', { cumVolume: 5_000 }));

    expect(result).toMatchObject({ ok: true, volumeDelta: 0 });
  });

  it('converts cumulative volume into non-negative deltas', () => {
    const cleaner = new TickCleaner();
    cleaner.clean(tick('09:15:01', { cumVolume: 100 }));

    const second = cleaner.clean(tick('09:15:02', { cumVolume: 110 }));
    const third = cleaner.clean(tick('09:15:03', { cumVolume: 125 }));

    expect(second).toMatchObject({ ok: true, volumeDelta: 10 });
    expect(third).toMatchObject({ ok: true, volumeDelta: 15 });
  });

  it('treats a lower cumulative volume on a later second as a reset', () => {
    const cleaner = new TickCleaner();
    cleaner.clean(tick('09:15:01', { cumVolume: 1_000 }));

    const reset = cleaner.clean(tick('09:15:02', { cumVolume: 40 }));
    const after = cleaner.clean(tick('09:15:03', { cumVolume: 55 }));

    expect(reset).toMatchObject({ ok: true, volumeDelta: 0 });
    expect(after).toMatchObject({ ok: true, volumeDelta: 15 });
  });

  it('drops exact duplicates but keeps same-second ticks with new volume', () => {
    const cleaner = new TickCleaner();
    cleaner.clean(tick('09:15:01', { cumVolume: 100 }));

    expect(cleaner.clean(tick('09:15:01', { cumVolume: 100 }))).toEqual({
      ok: false,
      reason: 'duplicate',
    });
    expect(cleaner.clean(tick('09:15:01', { cumVolume: 120 }))).toMatchObject({
      ok: true,
      volumeDelta: 20,
    });
  });

  it('keeps a same-second, same-volume tick whose price changed (volume can lag price)', () => {
    const cleaner = new TickCleaner();
    cleaner.clean(tick('09:15:01', { cumVolume: 100, price: 100 }));

    const repriced = cleaner.clean(
      tick('09:15:01', { cumVolume: 100, price: 99 }),
    );
    const redelivered = cleaner.clean(
      tick('09:15:01', { cumVolume: 100, price: 99 }),
    );

    expect(repriced).toMatchObject({ ok: true, volumeDelta: 0 });
    expect(redelivered).toEqual({ ok: false, reason: 'duplicate' });
  });

  it('drops ticks older than the last accepted one', () => {
    const cleaner = new TickCleaner();
    cleaner.clean(tick('09:15:05', { cumVolume: 100 }));

    expect(cleaner.clean(tick('09:15:04', { cumVolume: 90 }))).toEqual({
      ok: false,
      reason: 'out_of_order',
    });
  });

  it('drops a same-second tick whose volume went backwards', () => {
    const cleaner = new TickCleaner();
    cleaner.clean(tick('09:15:05', { cumVolume: 100 }));
    cleaner.clean(tick('09:15:05', { cumVolume: 130 }));

    expect(cleaner.clean(tick('09:15:05', { cumVolume: 110 }))).toEqual({
      ok: false,
      reason: 'out_of_order',
    });
  });

  it.each([
    ['zero price', { price: 0 }],
    ['negative volume', { cumVolume: -1 }],
    ['NaN price', { price: Number.NaN }],
    ['invalid timestamp', { ts: new Date('nope') }],
  ])('rejects invalid ticks (%s)', (_name, overrides) => {
    const cleaner = new TickCleaner();

    expect(cleaner.clean(tick('09:15:01', overrides))).toEqual({
      ok: false,
      reason: 'invalid',
    });
  });

  it('tracks each symbol independently', () => {
    const cleaner = new TickCleaner();
    cleaner.clean(tick('09:15:05', { symbol: 'NSE:TCS', cumVolume: 100 }));

    const other = cleaner.clean(
      tick('09:15:01', { symbol: 'NSE:INFY', cumVolume: 50 }),
    );

    expect(other).toMatchObject({ ok: true, volumeDelta: 0 });
  });
});
