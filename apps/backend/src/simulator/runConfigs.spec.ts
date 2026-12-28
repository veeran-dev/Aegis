import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rules } from '../config/rules';
import {
  listRunConfigs,
  loadAllRunConfigs,
  loadRunConfig,
  RunConfigError,
} from './runConfigs';

describe('run configs (configs/*.json)', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'run-configs-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const write = (name: string, body: unknown) =>
    writeFileSync(
      join(dir, `${name}.json`),
      typeof body === 'string' ? body : JSON.stringify(body),
    );

  it('loads experiments plus numeric overrides, leaving the live rules alone', () => {
    write('a', {
      name: 'a',
      experiments: ['orbLite'],
      overrides: { 'orb.minVolRatio': 1.2 },
    });
    const config = loadRunConfig('a', dir);
    expect(config.config.orb.requireBias).toBe(false);
    expect(config.config.orb.dayTypeGate).toBe('OFF');
    expect(config.config.orb.minVolRatio).toBe(1.2);
    expect(config.applied.map((a) => a.key)).toEqual([
      'orb.requireBias',
      'orb.dayTypeGate',
      'orb.minVolRatio',
    ]);
    expect(rules.orb.requireBias).toBe(true);
  });

  it('names the file and the problem for bad configs', () => {
    write('bad-json', '{ nope');
    write('bad-name', { name: 'has spaces' });
    write('extra', { name: 'extra', risk: { maxOpenPositions: 9 } });
    write('unknown', { name: 'unknown', experiments: ['noSuchThing'] });
    write('risky', {
      name: 'risky',
      overrides: { 'risk.maxOpenPositions': 9 },
    });
    expect(() => loadRunConfig('bad-json', dir)).toThrow(
      /bad-json\.json is not valid JSON/,
    );
    expect(() => loadRunConfig('bad-name', dir)).toThrow(
      /bad-name\.json: name:/,
    );
    expect(() => loadRunConfig('extra', dir)).toThrow(RunConfigError);
    expect(() => loadRunConfig('unknown', dir)).toThrow(
      /Unknown experiment noSuchThing/,
    );
    // risk.ts can never be changed from a config.
    expect(() => loadRunConfig('risky', dir)).toThrow(RunConfigError);
    expect(() => loadRunConfig('missing', dir)).toThrow(/not found/);
  });

  it('lists configs and rejects duplicate names', () => {
    write('one', { name: 'same' });
    write('two', { name: 'same' });
    expect(listRunConfigs(dir)).toEqual(['one', 'two']);
    expect(() => loadAllRunConfigs(dir)).toThrow(/Two configs are named same/);
  });

  it('every shipped config is valid', () => {
    const shipped = loadAllRunConfigs();
    expect(shipped.map((c) => c.name).sort()).toEqual([
      'atr-plan',
      'bigger-moves',
      'combined',
      'cost-atr-movers',
      'cost-filter-3',
      'cost-filter-4',
      'daily-movers',
      'day-rank',
      'min-profit',
      'morning-plan',
      'morning-plan-movers',
      'next-level',
      'orb-lite',
      'plan-by-expected',
      'plan-by-profit',
      'plan-by-scanner',
      'practice',
      'room-check',
      'scoring',
      'sideways-breakouts',
      'volume-exit',
      'volume-time-of-day',
    ]);
    for (const c of shipped) expect(c.applied.length).toBeGreaterThan(0);
  });
});
