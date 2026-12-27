import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, extname, isAbsolute, join } from 'node:path';
import { z } from 'zod';
import type { RulesConfig } from '../config/rules';
import { buildRunRules, type RuleOverride } from './ruleOverrides';

/**
 * Named rule configurations for replays: apps/backend/configs/<name>.json.
 * Each one is a set of experiments plus numeric overrides on top of the live
 * rules; nothing here changes the live rules. risk.ts cannot be overridden.
 */
export const RUN_CONFIGS_DIR = join(__dirname, '../../configs');

const fileSchema = z
  .object({
    name: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,40}$/, 'letters, digits, - and _ only'),
    description: z.string().max(300).optional(),
    experiments: z.array(z.string()).default([]),
    overrides: z.record(z.string(), z.number()).default({}),
  })
  .strict();

export interface RunConfig {
  name: string;
  description?: string;
  file: string;
  /** As written in the file, so the simulator screen can load it for editing. */
  experiments: string[];
  overrides: Record<string, number>;
  config: RulesConfig;
  applied: RuleOverride[];
}

export class RunConfigError extends Error {}

/** Loads one config by name (from `dir`) or by path; validates it fully. */
export function loadRunConfig(
  nameOrPath: string,
  dir = RUN_CONFIGS_DIR,
): RunConfig {
  const file =
    isAbsolute(nameOrPath) ||
    nameOrPath.includes('/') ||
    nameOrPath.endsWith('.json')
      ? nameOrPath
      : join(dir, `${nameOrPath}.json`);
  if (!existsSync(file)) {
    throw new RunConfigError(
      `Config ${nameOrPath} not found (${file}); known: ${
        listRunConfigs(dir).join(', ') || 'none'
      }`,
    );
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new RunConfigError(
      `${basename(file)} is not valid JSON: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  const parsed = fileSchema.safeParse(raw);
  if (!parsed.success) {
    throw new RunConfigError(
      `${basename(file)}: ${parsed.error.issues
        .map((i) => `${i.path.join('.') || 'file'}: ${i.message}`)
        .join('; ')}`,
    );
  }
  try {
    const { config, applied } = buildRunRules(
      parsed.data.experiments,
      parsed.data.overrides,
    );
    return {
      name: parsed.data.name,
      ...(parsed.data.description
        ? { description: parsed.data.description }
        : {}),
      file,
      experiments: parsed.data.experiments,
      overrides: parsed.data.overrides,
      config,
      applied,
    };
  } catch (error) {
    throw new RunConfigError(
      `${basename(file)}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

/** Config names in `dir` (file names without .json), sorted. */
export function listRunConfigs(dir = RUN_CONFIGS_DIR): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => extname(f) === '.json')
    .map((f) => basename(f, '.json'))
    .sort();
}

/** Every config in `dir`; names must be unique. */
export function loadAllRunConfigs(dir = RUN_CONFIGS_DIR): RunConfig[] {
  const configs = listRunConfigs(dir).map((name) => loadRunConfig(name, dir));
  const seen = new Set<string>();
  for (const c of configs) {
    if (seen.has(c.name))
      throw new RunConfigError(`Two configs are named ${c.name}`);
    seen.add(c.name);
  }
  return configs;
}
