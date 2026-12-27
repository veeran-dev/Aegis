import { candleFile } from '../../test/factories/candleFile';
import { riskConfig } from '../config/risk';
import { rules } from '../config/rules';
import { CandleDays } from './candleDays';
import { RuleOverrideError } from './ruleOverrides';
import { parseSetupTest, SetupTester, type SetupTestState } from './setupTest';

const DATE = '2026-12-22';
const STOCK = 'NSE:TCS';
const request = (setup: unknown = {}, dates = [DATE]) =>
  parseSetupTest({ dates, symbols: [STOCK], setup });

async function run(setup: unknown, dates?: string[]) {
  const states: SetupTestState[] = [];
  const tester = new SetupTester((s) => states.push(s));
  await tester.run(
    new CandleDays(candleFile(DATE, [STOCK], 12)),
    request(setup, dates),
  );
  return { states, last: tester.state(), tester };
}

describe('parseSetupTest', () => {
  it('defaults both sides to the current rules', () => {
    expect(request()).toMatchObject({
      setup: { name: 'Your setup', experiments: [], overrides: {} },
      against: { name: 'Current rules', experiments: [], overrides: {} },
    });
  });

  it.each([
    [{}, 'Pick at least one day'],
    [{ dates: [DATE], symbols: [] }, 'Pick at least one stock'],
    [
      { dates: [DATE], symbols: [STOCK], setup: { overrides: { capital: 1 } } },
      'capital is not a setting',
    ],
    [
      { dates: [DATE], symbols: [STOCK], setup: { overrides: [1] } },
      'not valid',
    ],
    [null, 'Pick at least one day'],
  ])('rejects %j', (body, message) => {
    expect(() => parseSetupTest(body)).toThrow(RuleOverrideError);
    expect(() => parseSetupTest(body)).toThrow(message);
  });
});

describe('SetupTester', () => {
  it('runs both sides over the day and changes no live rule', async () => {
    const before = JSON.stringify([rules, riskConfig]);
    const { states, last } = await run({
      name: 'loose',
      experiments: ['practice'],
      overrides: { 'targets.t2R': 3 },
    });
    expect(states[0]).toMatchObject({ status: 'running', done: 0, total: 1 });
    if (last.status !== 'finished') throw new Error(JSON.stringify(last));
    expect(last.days).toEqual([DATE]);
    expect(last.against.applied).toEqual([]);
    expect(last.setup.applied.map((a) => a.key)).toEqual([
      'practice.enabled',
      'targets.t2R',
    ]);
    for (const side of [last.setup, last.against]) {
      expect(side.analysis.totals.days).toBe(1);
      expect(side.analysis.funnel.candles5m).toBeGreaterThan(70);
      expect(side.analysis.findings.length).toBeGreaterThan(0);
    }
    expect(JSON.stringify([rules, riskConfig])).toBe(before);
  });

  it('reports a day without data and an unknown switch as errors', async () => {
    expect((await run({}, ['2020-01-01'])).last).toEqual({
      status: 'error',
      error: 'None of these days has data for the chosen stocks',
    });
    expect((await run({ experiments: ['nope'] })).last).toMatchObject({
      status: 'error',
      error: expect.stringContaining('Unknown experiment nope'),
    });
  });

  it('stopping leaves out the unfinished day', async () => {
    const tester: SetupTester = new SetupTester((s) => {
      if (s.status === 'running' && s.date) setImmediate(() => tester.stop());
    });
    await tester.run(new CandleDays(candleFile(DATE, [STOCK], 12)), request());
    expect(tester.state()).toMatchObject({ status: 'stopped', days: [] });
    expect(tester.running).toBe(false);
  });
});
