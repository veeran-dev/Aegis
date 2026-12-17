import { replayTicks } from './replay';
import { kiteTickEvent } from '../../test/factories/tick';

/** Deterministic pseudo-day: one tick per ~7 s with a wobbling price. */
function syntheticDay() {
  const events = [];
  let cumVolume = 0;
  for (let i = 0; i < 3_000; i += 1) {
    const seconds = 9 * 3600 + i * 7;
    const at = `${String(Math.floor(seconds / 3600)).padStart(2, '0')}:${String(
      Math.floor((seconds % 3600) / 60),
    ).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
    cumVolume += 10 + (i % 13);
    events.push(
      kiteTickEvent(at, {
        lastPrice: 100 + ((i * 7) % 23) / 10,
        volume: cumVolume,
      }),
    );
  }
  return events;
}

describe('replayTicks', () => {
  it('produces one 5m candle per bucket from 09:15 to 15:25 and complete 15m candles', async () => {
    const { candles5m, candles15m } = await replayTicks(syntheticDay(), [
      'NSE:TCS',
    ]);

    const starts = candles5m.map((c) => c.start.toISOString().slice(11, 16));
    expect(starts[0]).toBe('03:45'); // 09:15 IST
    expect(starts[starts.length - 1]).toBe('09:55'); // 15:25 IST
    expect(new Set(starts).size).toBe(75);
    expect(candles15m).toHaveLength(25);
    expect(candles5m.every((c) => c.low <= c.open && c.low <= c.close)).toBe(
      true,
    );
    expect(candles5m.every((c) => c.high >= c.open && c.high >= c.close)).toBe(
      true,
    );
    expect(candles5m.every((c) => c.volume >= 0)).toBe(true);
  });

  it('is deterministic across repeated runs', async () => {
    const first = await replayTicks(syntheticDay(), ['NSE:TCS']);
    const second = await replayTicks(syntheticDay(), ['NSE:TCS']);

    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  });

  it('rejects an empty recording', async () => {
    await expect(replayTicks([], ['NSE:TCS'])).rejects.toThrow(
      /Nothing to replay/,
    );
  });
});
