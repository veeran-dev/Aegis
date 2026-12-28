import { simulatorConfig } from '../config/simulator';
import type { AppLogger } from '../logger/appLogger';
import { sessionCandles } from '../../test/factories/candle';
import { kiteTickEvent } from '../../test/factories/tick';
import { RecordingLogger } from '../../test/mocks/memoryEventStore';
import type { DailyCandle } from '../types/candle';
import type { SimDayData } from './dayData';
import { rules } from '../config/rules';
import { applyRuleExperiments } from './ruleOverrides';
import { SimRunner, type SimRunnerDeps, type SimState } from './simRunner';

const DATE = '2026-12-17';
const STOCK = 'NSE:TCS';
const INDEX = 'NSE:NIFTY 50';
const config = { ...simulatorConfig, endAt: '10:30', maxStepMs: 5_000 };

function tradingDays(before: string, count: number): string[] {
  const days: string[] = [];
  const cursor = new Date(`${before}T12:00:00.000+05:30`);
  while (days.length < count) {
    cursor.setUTCDate(cursor.getUTCDate() - 1);
    const weekday = cursor.getUTCDay();
    if (weekday !== 0 && weekday !== 6) {
      days.unshift(cursor.toISOString().slice(0, 10));
    }
  }
  return days;
}

function dayData(rangePct = 4): SimDayData {
  const daily: DailyCandle[] = [];
  for (const [symbol, base] of [
    [STOCK, 100],
    [INDEX, 24_000],
  ] as const) {
    tradingDays(DATE, 40).forEach((tradeDate, i) => {
      const close = base * (1 + Math.sin(i / 3) * 0.01);
      daily.push({
        symbol,
        tradeDate,
        open: close * 0.998,
        high: close * (1 + rangePct / 200),
        low: close * (1 - rangePct / 200),
        close,
        volume: symbol === INDEX ? 0 : 200_000,
      });
    });
  }
  const intraday = ['2026-12-15', '2026-12-16'].flatMap((date) =>
    (['5m', '15m'] as const).flatMap((timeframe) => [
      ...sessionCandles({ date, timeframe, symbol: STOCK, seed: 3 }),
      ...sessionCandles({
        date,
        timeframe,
        symbol: INDEX,
        seed: 5,
        startPrice: 24_000,
      }),
    ]),
  );
  const ticks = [];
  let volume = 0;
  for (let s = 9 * 3600 + 15 * 60; s < 10 * 3600 + 30 * 60; s += 15) {
    const at = `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(
      Math.floor((s % 3600) / 60),
    ).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    const wave = Math.sin(s / 900);
    volume += 100 + Math.round(50 * (1 + wave));
    const price = Math.round((100 + wave * 1.5) * 20) / 20;
    ticks.push(
      kiteTickEvent(at, { instrument: STOCK, lastPrice: price, volume }),
      kiteTickEvent(at, {
        instrument: INDEX,
        instrumentToken: 256265,
        lastPrice: Math.round((24_000 + wave * 60) * 20) / 20,
      }),
    );
  }
  return { date: DATE, instruments: [INDEX, STOCK], ticks, daily, intraday };
}

const silent = (): AppLogger => new RecordingLogger();

function runner(overrides: Partial<SimRunnerDeps> = {}) {
  const events: string[] = [];
  const states: SimState[] = [];
  const sim = new SimRunner({
    data: dayData(),
    createLogger: silent,
    wait: async () => undefined,
    config,
    onEvent: (e) => {
      if (e.type !== 'tick') {
        events.push(`${e.type}|${e.ts}|${JSON.stringify(e.payload)}`);
      }
    },
    onState: (state) => states.push(state),
    ...overrides,
  });
  return { sim, events, states };
}

describe('SimRunner', () => {
  it('logs every candle decision and the regime (signal engine logs)', async () => {
    const logger = new RecordingLogger();
    const { sim } = runner({ createLogger: () => logger });
    await sim.run();
    const messages = logger.lines.map((l) => l.message);
    expect(messages).toContain('Simulation starting');
    expect(messages).toContain('Levels received');
    const evaluated = logger.lines.filter(
      (l) => l.message === 'Candle evaluated',
    );
    expect(evaluated.length).toBeGreaterThan(10);
    expect(evaluated[0].fields).toMatchObject({
      candle: expect.stringMatching(/^\d\d:\d\d$/),
      evaluated: 1,
      outcomes: expect.any(Object),
    });
    expect(
      logger.lines.some(
        (l) => l.message === 'Stock evaluated' && l.level === 'debug',
      ),
    ).toBe(true);
    expect(messages.some((m) => m.startsWith('[flow] candle.closed'))).toBe(
      true,
    );
    expect(messages).toContain('Simulation finished');
  });

  it('runs the pipeline over the recorded ticks', async () => {
    const { sim, states } = runner();
    const report = await sim.run();
    expect(sim.state()).toMatchObject({
      status: 'finished',
      ticksFed: dayData().ticks.length,
    });
    // 09:15-10:25 is 15 five-minute candles of the stock.
    expect(report.funnel.candles5m).toBeGreaterThanOrEqual(14);
    expect(report.funnel.evaluated).toBe(report.funnel.candles5m);
    expect(report.decisions[0]).toMatchObject({ symbol: STOCK });
    expect(states.map((s) => s.status)).toContain('running');
  });

  it('is deterministic: two runs emit identical events', async () => {
    const first = runner();
    const second = runner();
    await first.sim.run();
    await second.sim.run();
    expect(first.events.length).toBeGreaterThan(50);
    expect(second.events).toEqual(first.events);
  });

  it('pausing, stepping and resuming do not change the result', async () => {
    const straight = runner();
    await straight.sim.run();

    let paused = false;
    let steps = 0;
    const interrupted = runner({
      onState: (state) => {
        if (!paused && state.simTime >= `${DATE}T09:40`) {
          paused = true;
          interrupted.sim.pause();
          const advance = () => {
            const status = interrupted.sim.state().status;
            if (status === 'paused' && steps < 2) {
              steps += 1;
              interrupted.sim.step();
            } else if (status === 'paused') {
              interrupted.sim.resume();
              return;
            }
            setTimeout(advance, 0);
          };
          setTimeout(advance, 0);
        }
      },
    });
    await interrupted.sim.run();

    expect(paused).toBe(true);
    expect(steps).toBe(2);
    expect(interrupted.events).toEqual(straight.events);
  });

  it('step advances to the next 5-minute boundary and pauses again', async () => {
    let pausedAt: string[] = [];
    let started = false;
    const holder = runner({
      onState: (state) => {
        if (!started && state.simTime >= `${DATE}T09:31`) {
          started = true;
          holder.sim.pause();
        }
        if (state.status === 'paused') {
          pausedAt = [...pausedAt, state.simTime.slice(11, 16)];
          if (pausedAt.length === 1) setTimeout(() => holder.sim.step(), 0);
          else setTimeout(() => holder.sim.stop(), 0);
        }
      },
    });
    await holder.sim.run();
    expect(pausedAt).toEqual(['09:31', '09:35']);
    expect(holder.sim.state().status).toBe('stopped');
  });

  it('stop ends the day early and reports what ran', async () => {
    const holder = runner({
      onState: (state) => {
        if (state.simTime >= `${DATE}T09:20`) holder.sim.stop();
      },
    });
    const report = await holder.sim.run();
    expect(holder.sim.state().status).toBe('stopped');
    expect(holder.sim.state().ticksFed).toBeLessThan(dayData().ticks.length);
    expect(report.funnel.candles5m).toBeLessThan(5);
  });

  it('the run rules reach the signal engine (not the live rules)', async () => {
    const windowDetails = async (deps: Partial<SimRunnerDeps>) => {
      const details = new Set<string>();
      const holder = runner({
        ...deps,
        onEvent: (e) => {
          if (e.type !== 'rule.evaluated') return;
          const payload = e.payload as {
            results: Array<{ id: string; detail: string }>;
          };
          for (const r of payload.results) {
            if (r.id === 'C_WINDOW') details.add(r.detail);
          }
        },
      });
      await holder.sim.run();
      return [...details];
    };
    const runRules = {
      ...rules,
      time: { ...rules.time, setupEnd: '14:00' },
    };

    expect(await windowDetails({})).toEqual([
      `pullback window ${rules.time.entryStart}-${rules.time.setupEnd}`,
    ]);
    expect(await windowDetails({ rulesConfig: runRules })).toEqual([
      `pullback window ${rules.time.entryStart}-14:00`,
    ]);
  });

  it('skips a recorded stock that the live scanner would refuse', async () => {
    const evaluated = async (deps: Partial<SimRunnerDeps>) =>
      (await runner(deps).sim.run()).funnel.evaluated;
    // A 2% usual daily move is under the scanner's limit of about 2.1%.
    expect(await evaluated({ data: dayData(2) })).toBe(0);
    expect((await runner({ data: dayData(2) }).sim.run()).filtered).toEqual([
      {
        symbol: STOCK,
        reason: expect.stringMatching(/^average range 2.00% below/) as string,
      },
    ]);
    expect(
      await evaluated({
        data: dayData(2),
        config: { ...config, applyScannerFilters: false },
      }),
    ).toBeGreaterThan(10);
  });

  it('leaves out stocks that do not move every day when dailyMovers is on', async () => {
    const reasons = async (experiments: string[]) =>
      (
        await runner({
          rulesConfig: applyRuleExperiments(experiments).config,
        }).sim.run()
      ).filtered;
    expect(await reasons([])).toEqual([]);
    // Moves 4% a day, but trades only about ₹2 crore.
    expect(await reasons(['dailyMovers'])).toEqual([
      {
        symbol: STOCK,
        reason: expect.stringMatching(/on only 0 of the last 10/) as string,
      },
    ]);
  });

  it('prepares only the best stocks of the day with the morning plan on', async () => {
    const { config: plan } = applyRuleExperiments(['morningPlan']);
    const { sim, events } = runner({ rulesConfig: plan });
    await sim.run();
    const plans = events.filter((e) => e.startsWith('plan.ready'));
    expect(plans).toHaveLength(2);
    expect(plans[0]).toContain('"stage":"BEFORE_OPEN"');
    expect(plans[1]).toContain('"stage":"OPENING_RANGE"');
  });

  it('knows the sector of a stock outside the Nifty 100', async () => {
    const outside = 'NSE:MTARTECH';
    const data = dayData();
    const { sim, events } = runner({
      data: {
        ...data,
        instruments: [INDEX, outside],
        daily: data.daily.map((d) =>
          d.symbol === STOCK ? { ...d, symbol: outside } : d,
        ),
      },
    });
    await sim.run();
    const picks = events.find((e) => e.startsWith('watchlist.selected'));
    expect(picks).toMatch(/"symbol":"NSE:MTARTECH","sector":"[A-Z]/);
  });

  it('applies the gap filter to pre-open prices recorded before 09:12', async () => {
    const data = dayData();
    const early = kiteTickEvent('09:10:00', {
      instrument: STOCK,
      lastPrice: 110,
      volume: 0,
    });
    const { sim } = runner({
      data: { ...data, ticks: [early, ...data.ticks] },
    });
    expect((await sim.run()).funnel.evaluated).toBe(0);
  });

  it('orbTrendGate leaves the live rules untouched', () => {
    const { config } = applyRuleExperiments(['orbTrendGate']);
    expect(config.orb.dayTypeGate).toBe('CPR_OR_TREND');
    expect(rules.orb.dayTypeGate).toBe('CPR');
  });

  it('uses what-if rules and lists them in the state', async () => {
    const holder = runner({
      whatIf: [{ key: 'breakout.minVolRatio', from: 1.8, to: 1 }],
    });
    await holder.sim.run();
    expect(holder.sim.state().whatIf).toEqual([
      { key: 'breakout.minVolRatio', from: 1.8, to: 1 },
    ]);
  });
});
