import { z } from 'zod';
import { TRADING_MODES, type TradingMode } from '../types/core';

const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;

const envSchema = z
  .object({
    TRADING_MODE: z.enum(TRADING_MODES).default('paper'),
    CONFIRM_LIVE: z.string().optional(),
    LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
    DATABASE_URL: z.string().url(),
    ANTHROPIC_API_KEY: z.string().min(1).optional(),
    ANTHROPIC_MODEL: z.string().min(1).optional(),
    PRACTICE_MODE: z.enum(['on', 'off']).default('off'),
    PICKS_TRADING: z.enum(['on', 'off']).default('off'),
    PICKS_NEWS_EXIT: z.enum(['on', 'off']).default('off'),
    TRADING_ENABLED: z.enum(['true', 'false']).default('false'),
    MARKET_DATA_WATCHLIST: z.string().default('NSE:TCS'),
    EVENT_SPILL_DIR: z.string().min(1).default('data/event-spill'),
    LOG_DIR: z.string().min(1).default('logs'),
  })
  .superRefine((env, ctx) => {
    if (env.TRADING_MODE === 'live' && env.CONFIRM_LIVE !== 'yes') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['CONFIRM_LIVE'],
        message: 'TRADING_MODE=live requires CONFIRM_LIVE=yes',
      });
    }
    if (env.TRADING_MODE !== 'paper' && env.PRACTICE_MODE === 'on') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['PRACTICE_MODE'],
        message: 'PRACTICE_MODE=on only works with TRADING_MODE=paper',
      });
    }
    if (env.TRADING_MODE !== 'paper' && env.PICKS_TRADING === 'on') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['PICKS_TRADING'],
        message: 'PICKS_TRADING=on only works with TRADING_MODE=paper',
      });
    }
  });

export interface TradingEnv {
  readonly mode: TradingMode;
  readonly logLevel: (typeof LOG_LEVELS)[number];
  readonly databaseUrl: string;
  readonly eventSpillDir: string;
  /** Directory for the daily log file (console output is kept as well). */
  readonly logDir: string;
  /** The trading pipeline only runs when explicitly enabled. */
  readonly tradingEnabled: boolean;
  /** Practice entries on top of the rule set; paper mode only. */
  readonly practice: boolean;
  /** The chosen daily picks are followed and traded on paper. */
  readonly picksTrading: boolean;
  /** Strong news against a daily pick closes its paper trade. */
  readonly picksNewsExit: boolean;
  /** News scoring runs only when a key is set; otherwise news stays neutral. */
  readonly anthropicApiKey?: string;
  readonly anthropicModel?: string;
  readonly watchlist: readonly string[];
}

export class EnvValidationError extends Error {}

/**
 * Single place that reads trading-related environment variables.
 * Fails fast with a message that names the invalid variables only
 * (never their values).
 */
export function loadTradingEnv(
  source: Record<string, string | undefined> = process.env,
): TradingEnv {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new EnvValidationError(`Invalid environment: ${problems}`);
  }
  const env = parsed.data;
  return Object.freeze({
    mode: env.TRADING_MODE,
    logLevel: env.LOG_LEVEL,
    databaseUrl: env.DATABASE_URL,
    eventSpillDir: env.EVENT_SPILL_DIR,
    logDir: env.LOG_DIR,
    tradingEnabled: env.TRADING_ENABLED === 'true',
    practice: env.PRACTICE_MODE === 'on',
    picksTrading: env.PICKS_TRADING === 'on',
    picksNewsExit: env.PICKS_NEWS_EXIT === 'on',
    ...(env.ANTHROPIC_API_KEY
      ? { anthropicApiKey: env.ANTHROPIC_API_KEY }
      : {}),
    ...(env.ANTHROPIC_MODEL ? { anthropicModel: env.ANTHROPIC_MODEL } : {}),
    watchlist: Object.freeze(
      env.MARKET_DATA_WATCHLIST.split(',')
        .map((symbol) => symbol.trim())
        .filter((symbol) => symbol.length > 0),
    ),
  });
}

/** Cheap pre-check so a disabled pipeline does not need the full environment. */
export function isTradingEnabled(
  source: Record<string, string | undefined> = process.env,
): boolean {
  return source.TRADING_ENABLED === 'true';
}

/** `npm run day` sets this: the app closes itself after the market does. */
export function exitsAfterClose(
  source: Record<string, string | undefined> = process.env,
): boolean {
  return source.EXIT_AFTER_CLOSE === 'on';
}

const swingEnvSchema = z.object({
  SWING_MODE: z.enum(['on', 'off']).default('off'),
  DATABASE_URL: z.string().url(),
});

export interface SwingEnv {
  /** The swing paper account only moves when this is on. */
  readonly enabled: boolean;
  readonly databaseUrl: string;
}

/** Settings of `npm run swing`. The intraday app does not read SWING_MODE. */
export function loadSwingEnv(
  source: Record<string, string | undefined> = process.env,
): SwingEnv {
  const parsed = swingEnvSchema.safeParse(source);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new EnvValidationError(`Invalid environment: ${problems}`);
  }
  return Object.freeze({
    enabled: parsed.data.SWING_MODE === 'on',
    databaseUrl: parsed.data.DATABASE_URL,
  });
}
