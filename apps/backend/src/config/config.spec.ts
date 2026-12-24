import { EnvValidationError, loadTradingEnv } from './env';
import { riskConfig } from './risk';
import { rules } from './rules';
import { marketProtectionValue } from './execution';

const VALID = { DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/db' };

describe('loadTradingEnv', () => {
  it('defaults to paper mode and applies defaults', () => {
    const env = loadTradingEnv(VALID);

    expect(env).toMatchObject({
      mode: 'paper',
      logLevel: 'info',
      databaseUrl: VALID.DATABASE_URL,
    });
  });

  it('refuses live mode without CONFIRM_LIVE=yes', () => {
    expect(() => loadTradingEnv({ ...VALID, TRADING_MODE: 'live' })).toThrow(
      EnvValidationError,
    );
    expect(() =>
      loadTradingEnv({
        ...VALID,
        TRADING_MODE: 'live',
        CONFIRM_LIVE: 'true',
      }),
    ).toThrow(/CONFIRM_LIVE/);
  });

  it('accepts live mode only with the explicit confirmation', () => {
    const env = loadTradingEnv({
      ...VALID,
      TRADING_MODE: 'live',
      CONFIRM_LIVE: 'yes',
    });

    expect(env.mode).toBe('live');
  });

  it('fails fast on a missing database url and on unknown modes', () => {
    expect(() => loadTradingEnv({})).toThrow(/DATABASE_URL/);
    expect(() => loadTradingEnv({ ...VALID, TRADING_MODE: 'yolo' })).toThrow(
      /TRADING_MODE/,
    );
  });

  it('never echoes secret values in the error message', () => {
    const secret = 'postgres-password-123';
    let message = '';

    try {
      loadTradingEnv({ DATABASE_URL: `not a url ${secret}` });
    } catch (error) {
      message = error instanceof Error ? error.message : '';
    }

    expect(message).toContain('DATABASE_URL');
    expect(message).not.toContain(secret);
  });
});

describe('config immutability', () => {
  it('freezes risk and rules config at every depth', () => {
    expect(Object.isFrozen(riskConfig)).toBe(true);
    expect(Object.isFrozen(riskConfig.entryWindow)).toBe(true);
    expect(Object.isFrozen(rules.time.lunch)).toBe(true);
    expect(() => {
      (riskConfig as { capital: number }).capital = 1;
    }).toThrow(TypeError);
  });

  describe('market protection configuration', () => {
    it('maps AUTO and accepts valid percent boundaries', () => {
      expect(marketProtectionValue({ mode: 'AUTO' })).toBe(-1);
      expect(marketProtectionValue({ mode: 'PERCENT', value: 0.01 })).toBe(
        0.01,
      );
      expect(marketProtectionValue({ mode: 'PERCENT', value: 10 })).toBe(10);
    });

    it.each([0, -1, 10.01, NaN, Infinity])(
      'rejects invalid percent %s',
      (value) => {
        expect(() => marketProtectionValue({ mode: 'PERCENT', value })).toThrow(
          /market protection/,
        );
      },
    );
  });
});

describe('PRACTICE_MODE', () => {
  it('is off unless switched on', () => {
    expect(loadTradingEnv(VALID).practice).toBe(false);
    expect(loadTradingEnv({ ...VALID, PRACTICE_MODE: 'on' }).practice).toBe(
      true,
    );
  });

  it('is refused outside paper mode', () => {
    expect(() =>
      loadTradingEnv({
        ...VALID,
        PRACTICE_MODE: 'on',
        TRADING_MODE: 'live',
        CONFIRM_LIVE: 'yes',
      }),
    ).toThrow(/PRACTICE_MODE/);
  });
});
