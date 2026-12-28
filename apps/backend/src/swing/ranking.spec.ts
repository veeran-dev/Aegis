import { swingConfig } from '../config/swing';
import { parsePurpose } from './corporateActions';
import { buildSeries, currentSymbol, type DayBars } from './history';
import { rankShares, volatility } from './ranking';
import type { SwingAction, SwingBar } from './types';

const N = 260;
const date = (i: number) =>
  new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
const bar = (symbol: string, close: number, turnover = 1e7): SwingBar => ({
  symbol,
  open: close,
  high: close * 1.01,
  low: close * 0.99,
  close,
  turnover,
});
/** Wobbles so that the volatility is not zero. */
const path = (daily: number, i: number) =>
  100 * (1 + daily) ** i * (i % 2 ? 1.01 : 1);
const market = (change: (bars: SwingBar[], i: number) => SwingBar[]) =>
  Array.from({ length: N }, (_, i): DayBars => {
    const bars = [
      bar('NIFTYBEES', path(0.001, i), 1e9),
      bar('FAST', path(0.004, i)),
      bar('SLOW', path(0.001, i)),
      bar('DOWN', path(-0.001, i)),
    ];
    return { date: date(i), bars: change(bars, i) };
  });
const rank = (
  days: DayBars[],
  actions: SwingAction[] = [],
  cfg = swingConfig.rule,
) =>
  rankShares(
    days[days.length - 1].date,
    buildSeries(days, actions, []),
    new Set(['NIFTYBEES']),
    cfg,
  );
const names = (r: ReturnType<typeof rank>) => r.ranked.map((x) => x.symbol);

describe('ranking', () => {
  it('puts the strongest first and leaves ETFs out', () => {
    const r = rank(market((b) => b));
    expect(names(r)).toEqual(['FAST', 'SLOW', 'DOWN']);
    expect(r.market.strong).toBe(true);
    expect(r.ranked[2].score).toBeLessThan(0);
  });

  it('ignores the latest five sessions for strength', () => {
    const jump = market((b, i) =>
      b.map((x) => (x.symbol === 'DOWN' && i >= N - 5 ? bar('DOWN', 500) : x)),
    );
    const down = rank(jump).ranked.find((x) => x.symbol === 'DOWN');
    expect(down?.strength).toBeLessThan(0);
  });

  it('needs enough history, price and trading', () => {
    const young = market((b, i) =>
      i < 11 ? b.filter((x) => x.symbol !== 'FAST') : b,
    );
    expect(names(rank(young))).not.toContain('FAST');
    const untraded = market((b, i) =>
      i === N - 1 ? b.filter((x) => x.symbol !== 'FAST') : b,
    );
    expect(names(rank(untraded))).not.toContain('FAST');
    const cheap = market((b) =>
      b.map((x) => (x.symbol === 'FAST' ? bar('FAST', x.close / 10) : x)),
    );
    expect(names(rank(cheap))).not.toContain('FAST');
  });

  it('compares only the most traded shares', () => {
    const thin = market((b) =>
      b.map((x) => (x.symbol === 'FAST' ? { ...x, turnover: 10 } : x)),
    );
    const cfg = { ...swingConfig.rule, poolSize: 2 } as never;
    expect(names(rank(thin, [], cfg))).toEqual(['SLOW', 'DOWN']);
  });

  it('gives the same ranking with a bonus issue in the middle', () => {
    const actions: SwingAction[] = [
      {
        symbol: 'FAST',
        exDate: date(200),
        purpose: 'BONUS 1:1',
        ...parsePurpose('BONUS 1:1')!,
      },
    ];
    const halved = market((b, i) =>
      b.map((x) =>
        x.symbol === 'FAST' && i >= 200 ? bar('FAST', x.close / 2) : x,
      ),
    );
    const plain = rank(market((b) => b)).ranked[0];
    const adjusted = rank(halved, actions).ranked[0];
    expect(adjusted.symbol).toBe('FAST');
    expect(adjusted.score).toBeCloseTo(plain.score, 8);
  });

  it('calls the market weak below its average', () => {
    const fall = market((b, i) =>
      b.map((x) =>
        x.symbol === 'NIFTYBEES' && i === N - 1 ? bar('NIFTYBEES', 90) : x,
      ),
    );
    expect(rank(fall).market.strong).toBe(false);
  });

  it('refuses to judge the market with missing prices', () => {
    const gap = market((b) => b.filter((x) => x.symbol !== 'NIFTYBEES'));
    expect(() => rank(gap)).toThrow('NIFTYBEES');
  });

  it('needs a minimum of returns for the volatility', () => {
    expect(volatility(new Float64Array(50).fill(1), 126, 100)).toBeNaN();
  });
});

describe('renames', () => {
  const renames = [
    { from: 'OLD', to: 'MID', date: '2026-03-01' },
    { from: 'MID', to: 'NEW', date: '2026-06-01' },
  ];
  it('follows a chain, but only up to the asked date', () => {
    expect(currentSymbol('OLD', '2026-01-01', '2026-12-01', renames)).toBe(
      'NEW',
    );
    expect(currentSymbol('OLD', '2026-01-01', '2026-04-01', renames)).toBe(
      'MID',
    );
  });
  it('leaves a later company with a reused symbol alone', () => {
    expect(currentSymbol('OLD', '2026-04-01', '2026-12-01', renames)).toBe(
      'OLD',
    );
  });
});
