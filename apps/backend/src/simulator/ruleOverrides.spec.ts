import { riskConfig } from '../config/risk';
import { rules } from '../config/rules';
import {
  applyRuleOverrides,
  overridableRules,
  RuleOverrideError,
  applyRuleExperiments,
  buildRunRules,
} from './ruleOverrides';

describe('applyRuleOverrides', () => {
  it('applies an allowed numeric override to a copy', () => {
    const { config, applied } = applyRuleOverrides({
      'breakout.minVolRatio': 1.2,
    });
    expect(config.breakout.minVolRatio).toBe(1.2);
    expect(applied).toEqual([
      { key: 'breakout.minVolRatio', from: 1.8, to: 1.2 },
    ]);
    // Live rules are untouched and the copy is frozen.
    expect(rules.breakout.minVolRatio).toBe(1.8);
    expect(Object.isFrozen(config.breakout)).toBe(true);
    expect(config.time).toEqual(rules.time);
  });

  it('accepts the single allowed regime key', () => {
    const { config } = applyRuleOverrides({ 'regime.minNiftyMovePct': 0.1 });
    expect(config.regime.minNiftyMovePct).toBe(0.1);
    expect(config.regime.shockPct15m).toBe(rules.regime.shockPct15m);
  });

  it('boundary: 0 is allowed, an unchanged value is not listed', () => {
    const { config, applied } = applyRuleOverrides({
      'filters.cooldownCandles': 0,
      'orb.maxGapPct': rules.orb.maxGapPct,
    });
    expect(config.filters.cooldownCandles).toBe(0);
    expect(applied.map((a) => a.key)).toEqual(['filters.cooldownCandles']);
  });

  it.each([
    ['time.cutoff', 1],
    ['engine.batchWindowMs', 1],
    ['regime.shockPct15m', 3],
    ['breakout.mode', 1],
    ['breakout.unknown', 1],
    ['maxOpenPositions', 5],
    ['risk.capital', 1],
  ])('rejects %s (not overridable)', (key, value) => {
    expect(() => applyRuleOverrides({ [key]: value })).toThrow(
      RuleOverrideError,
    );
  });

  it.each([-0.1, Number.NaN, Number.POSITIVE_INFINITY, '1.2', null])(
    'rejects the value %p',
    (value) => {
      expect(() =>
        applyRuleOverrides({ 'breakout.minVolRatio': value }),
      ).toThrow(RuleOverrideError);
    },
  );

  it('only reaches rules.ts sections and never risk limits', () => {
    const before = JSON.stringify(riskConfig);
    const keys = overridableRules().map((r) => r.key);
    for (const key of keys) {
      expect(key).toMatch(
        /^(orb|breakout|pullback|filters|cpr|stop|targets|scoring|manage|practice|dayRank|room|plannedProfit|costFilter|biggerMoves|atrPlan|dailyMovers|morningPlan|planRank|nextLevel|volumeExit)\.|^regime\.minNiftyMovePct$/,
      );
    }
    expect(keys).toContain('pullback.triggerVolRatio');
    expect(keys).not.toContain('breakout.mode');
    const all = Object.fromEntries(keys.map((key) => [key, 0]));
    applyRuleOverrides(all);
    expect(JSON.stringify(riskConfig)).toBe(before);
  });
});

describe('rule experiments', () => {
  it('orbTrendGate switches the ORB day-type gate for that run only', () => {
    const { config, applied } = applyRuleExperiments(['orbTrendGate']);

    expect(config.orb.dayTypeGate).toBe('CPR_OR_TREND');
    expect(rules.orb.dayTypeGate).toBe('CPR');
    expect(applied).toEqual([
      { key: 'orb.dayTypeGate', from: 'CPR', to: 'CPR_OR_TREND' },
    ]);
    expect(Object.isFrozen(config.orb)).toBe(true);
  });

  it('volByTimeOfDay switches the volume basis for that run only', () => {
    const { config, applied } = applyRuleExperiments(['volByTimeOfDay']);
    expect(config.volume.basis).toBe('TIME_OF_DAY');
    expect(rules.volume.basis).toBe('ROLLING_20');
    expect(applied).toEqual([
      { key: 'volume.basis', from: 'ROLLING_20', to: 'TIME_OF_DAY' },
    ]);
  });

  it('orbLite changes two settings; sidewaysAllSetups one', () => {
    expect(applyRuleExperiments(['orbLite']).applied).toEqual([
      { key: 'orb.requireBias', from: 'true', to: 'false' },
      { key: 'orb.dayTypeGate', from: 'CPR', to: 'OFF' },
    ]);
    expect(
      applyRuleExperiments(['sidewaysAllSetups']).config.regime.sidewaysSetups,
    ).toBe('ALL');
    expect(rules.regime.sidewaysSetups).toBe('PULLBACK_ONLY');
  });

  it('scoring decides only in a run; live it is information only', () => {
    expect(applyRuleExperiments(['scoring']).config.scoring.mode).toBe('ON');
    expect(rules.scoring.mode).toBe('SHADOW');
  });

  it('rejects unknown experiments and non-string names', () => {
    expect(() => applyRuleExperiments(['nope'])).toThrow(RuleOverrideError);
    expect(() => applyRuleExperiments([42])).toThrow(/Unknown experiment/);
  });

  it('is off in the live rules', () => {
    expect(rules.orb.dayTypeGate).toBe('CPR');
  });

  it('combines experiments with numeric overrides', () => {
    const { config, applied } = buildRunRules(['orbTrendGate'], {
      'orb.minVolRatio': 1.2,
    });

    expect(config.orb.dayTypeGate).toBe('CPR_OR_TREND');
    expect(config.orb.minVolRatio).toBe(1.2);
    expect(applied.map((a) => a.key)).toEqual([
      'orb.dayTypeGate',
      'orb.minVolRatio',
    ]);
  });

  it('a string switch cannot be set through numeric overrides', () => {
    expect(() =>
      buildRunRules([], { 'orb.dayTypeGate': 'CPR_OR_TREND' }),
    ).toThrow(RuleOverrideError);
  });
});
