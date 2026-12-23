import { z } from 'zod';
import { TRADING_MODES } from '../types/core';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const FilterQuery = z.object({
  mode: z.enum(TRADING_MODES).default('paper'),
  from: date.optional(),
  to: date.optional(),
  symbol: z.string().max(40).optional(),
  setup: z.string().max(40).optional(),
});

export const BreakdownQuery = FilterQuery.extend({
  by: z.enum([
    'setup',
    'symbol',
    'timeBucket',
    'weekday',
    'regime',
    'alignment',
    'newsBucket',
    'exitReason',
    'side',
  ]),
});

export const EtlQuery = z.object({
  mode: z.enum(TRADING_MODES).default('paper'),
  date,
});

export const TimelineQuery = z.object({
  mode: z.enum(TRADING_MODES).default('paper'),
  symbol: z.string().regex(/^NSE:[A-Z0-9&._-]{1,30}$/),
  date,
});
