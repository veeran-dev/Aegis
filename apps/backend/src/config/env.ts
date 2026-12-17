import { z } from 'zod';
import { TRADING_MODES, type TradingMode } from '../types/core';

const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;

const envSchema = z
  .object({
    TRADING_MODE: z.enum(TRADING_MODES).default('paper'),
    CONFIRM_LIVE: z.string().optional(),
    LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
    DATABASE_URL: z.string().url(),
    EVENT_SPILL_DIR: z.string().min(1).default('data/event-spill'),
  })
  .superRefine((env, ctx) => {
    if (env.TRADING_MODE === 'live' && env.CONFIRM_LIVE !== 'yes') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['CONFIRM_LIVE'],
        message: 'TRADING_MODE=live requires CONFIRM_LIVE=yes',
      });
    }
  });

export interface TradingEnv {
  readonly mode: TradingMode;
  readonly logLevel: (typeof LOG_LEVELS)[number];
  readonly databaseUrl: string;
  readonly eventSpillDir: string;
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
  });
}
