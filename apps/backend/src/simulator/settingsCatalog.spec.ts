import { rules } from '../config/rules';
import { RuleOverrideError } from './ruleOverrides';
import {
  checkSettings,
  SETTING_GROUPS,
  settingsForScreen,
} from './settingsCatalog';

describe('settings of the simulator screen', () => {
  const all = settingsForScreen().flatMap((g) => g.settings);

  it('shows today’s value of every setting, inside its own limits', () => {
    expect(all.find((s) => s.key === 'targets.t2R')?.value).toBe(
      rules.targets.t2R,
    );
    expect(new Set(all.map((s) => s.key)).size).toBe(all.length);
    for (const s of all) {
      expect(() => checkSettings({ [s.key]: s.value })).not.toThrow();
    }
  });

  it('leaves out settings a replay ignores', () => {
    const keys = SETTING_GROUPS.flatMap((g) => Object.keys(g.settings));
    for (const key of [
      'filters.maxSpreadPct',
      'filters.depthMult',
      'filters.newsBlock',
      'pullback.zoneAtr',
      'manage.newsExitScore',
    ]) {
      expect(keys).not.toContain(key);
    }
  });

  it('accepts the limits and rejects anything past them', () => {
    expect(() =>
      checkSettings({ 'targets.t1ExitFrac': 0, 'manage.trailCandles': 30 }),
    ).not.toThrow();
    expect(() => checkSettings({ 'targets.t1ExitFrac': 1.01 })).toThrow(
      'Share sold at the first target must be a number from 0 to 1',
    );
    expect(() => checkSettings({ 'manage.trailCandles': 0 })).toThrow(
      'whole number from 1 to 30',
    );
    expect(() => checkSettings({ 'manage.trailCandles': 2.5 })).toThrow(
      RuleOverrideError,
    );
    expect(() => checkSettings({ 'targets.t2R': '3' })).toThrow(
      RuleOverrideError,
    );
  });

  it.each(['risk.capital', 'capital', 'time.cutoff'])(
    'rejects %s, which is not a setting',
    (key) => expect(() => checkSettings({ [key]: 1 })).toThrow('not a setting'),
  );
});
