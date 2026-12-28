import { picksConfig } from '../config/picks';
import {
  DalalosLimitError,
  type DalalosLimit,
} from '../fundamental-analysis/dalalos.client';
import type { DalalEnvelope } from '../fundamental-analysis/fundamental.types';
import { PicksFundamentals, type FundamentalsDeps } from './fundamentals';
import type { Fundamentals } from './types';

const { gapMs, retryWaitMs, retries } = picksConfig.fundamentals;
const START = Date.parse('2026-12-28T22:30:00+05:30');

const envelope = (data: Record<string, unknown>) =>
  ({ status: 'success', data, stale: false } as unknown as DalalEnvelope);
const FINANCIALS = envelope({
  company_type: 'general',
  period_type: 'annual',
  periods: [{ period_end: '2026-03-31', ratios: { net_margin: 0.1 } }],
  growth: {
    revenue: { yoy: 0.1, latest_period: '2026-03-31' },
    net_income: { yoy: 0.1, latest_period: '2026-03-31' },
  },
});
const SHAREHOLDING = envelope({ periods: [{ detail: { pledged_pct: 0 } }] });

/** `refusals`: what DalalOS answers to the first calls, null for success. */
function setup(
  refusals: (Error | null)[] = [],
  saved?: Fundamentals,
  over: Partial<FundamentalsDeps> = {},
) {
  let now = START;
  const calls: number[] = [];
  const answer = async (value: DalalEnvelope) => {
    calls.push(now - START);
    const refusal = refusals.shift();
    if (refusal) throw refusal;
    return value;
  };
  const source = new PicksFundamentals({
    clock: { now: () => new Date(now) } as FundamentalsDeps['clock'],
    provider: {
      financials: () => answer(FINANCIALS),
      shareholding: () => answer(SHAREHOLDING),
    },
    saved: async (_, since) =>
      saved?.asOf && saved.asOf >= since ? saved : undefined,
    sleep: async (ms) => void (now += ms),
    ...over,
  });
  return { source, calls };
}
const limit = (kind: DalalosLimit) => new DalalosLimitError(kind);
const old = (asOf: string): Fundamentals => ({
  score: 50,
  note: null,
  facts: [],
  asOf,
});

describe('PicksFundamentals', () => {
  it('scores a stock and keeps the calls apart', async () => {
    const { source, calls } = setup();
    const result = await source.get('A');
    expect(result).toMatchObject({ score: 100, asOf: '2026-12-28' });
    expect(result.missing).toBeUndefined();
    await source.get('B');
    expect(calls).toEqual([0, gapMs, 2 * gapMs, 3 * gapMs]);
  });

  it('waits after a rate limit and repeats only the refused call', async () => {
    const { source, calls } = setup([null, limit('RATE_LIMITED')]);
    expect((await source.get('A')).score).toBe(100);
    expect(calls).toEqual([0, gapMs, gapMs + retryWaitMs]);
  });

  it('stops asking when the limit stays, and says so', async () => {
    const { source, calls } = setup(
      Array.from({ length: 20 }, () => limit('RATE_LIMITED')),
    );
    expect((await source.get('A')).missing).toBe('RATE_LIMITED');
    expect(await source.get('B')).toMatchObject({
      score: null,
      missing: 'RATE_LIMITED',
      note: expect.stringContaining('rate limit'),
    });
    expect(calls).toHaveLength(retries + 1);
  });

  it('does not wait when the monthly credits are used up', async () => {
    const { source, calls } = setup([limit('CREDITS_USED')]);
    expect((await source.get('A')).missing).toBe('CREDITS_USED');
    expect((await source.get('B')).missing).toBe('CREDITS_USED');
    expect(calls).toEqual([0]);
  });

  it('goes on with the next stock after another failure', async () => {
    const { source } = setup([new Error('no such company')]);
    expect((await source.get('A')).missing).toBe('FAILED');
    expect((await source.get('B')).score).toBe(100);
  });

  it('uses fundamentals of the last 7 days without asking', async () => {
    const { source, calls } = setup([], old('2026-12-21'));
    expect(await source.get('A')).toEqual(old('2026-12-21'));
    expect(calls).toEqual([]);
  });

  it('uses older ones only when DalalOS fails, up to 30 days', async () => {
    expect((await setup([], old('2026-12-20')).source.get('A')).score).toBe(
      100,
    );
    const down = () => [new Error('down')];
    expect(await setup(down(), old('2026-12-20')).source.get('A')).toEqual(
      old('2026-12-20'),
    );
    expect(
      (await setup(down(), old('2026-11-27')).source.get('A')).missing,
    ).toBe('FAILED');
  });
});
