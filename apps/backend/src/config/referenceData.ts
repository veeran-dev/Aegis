import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { deepFreeze, type DeepReadonly } from './deepFreeze';

const symbol = z.string().regex(/^NSE:[A-Z0-9&._-]+$/);
const date = z.string().date();
const eventTime = z
  .string()
  .datetime({ offset: true })
  .refine((value) => value.endsWith('+05:30'), 'Expected +05:30 offset')
  .refine(
    (value) => date.safeParse(value.slice(0, 10)).success,
    'Invalid date',
  );

const sectorsSchema = z.record(symbol, z.string().trim().min(1));
/** Business groups whose stocks move together on group news (e.g. Adani). */
const groupsSchema = z.record(symbol, z.string().trim().min(1));
const eventsSchema = z.array(
  z
    .object({
      name: z.string().trim().min(1),
      at: eventTime,
      scope: z.union([z.literal('ALL'), symbol]).optional(),
    })
    .strict(),
);
const asmGsmSchema = z
  .object({ asOf: date, symbols: z.array(symbol) })
  .strict();

export type ScheduledEvent = DeepReadonly<z.infer<typeof eventsSchema>[number]>;
export type ReferenceData = DeepReadonly<{
  sectors: z.infer<typeof sectorsSchema>;
  groups: z.infer<typeof groupsSchema>;
  events: z.infer<typeof eventsSchema>;
  asmGsm: z.infer<typeof asmGsmSchema>;
}>;

export const referenceDataConfig = deepFreeze({ eventLookaheadDays: 30 });

function readReferenceFile<T>(
  directory: string,
  filename: string,
  schema: z.ZodType<T>,
): T {
  let contents: string;
  try {
    contents = readFileSync(join(directory, filename), 'utf8');
  } catch {
    throw new Error(`Reference data ${filename}: unable to read file`);
  }
  let input: unknown;
  try {
    input = JSON.parse(contents);
  } catch {
    throw new Error(`Reference data ${filename}: invalid JSON`);
  }
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((issue) => {
      if (
        (filename === 'sectors.json' || filename === 'groups.json') &&
        issue.path.length
      )
        return '<entry>';
      return issue.path.length ? issue.path.join('.') : '<root>';
    });
    throw new Error(
      `Reference data ${filename}: invalid field(s): ${fields.join(', ')}`,
    );
  }
  return parsed.data;
}

/** apps/backend/data-ref, where all hand-maintained reference files live. */
export const REFERENCE_DATA_DIR = join(__dirname, '../../data-ref');

export function loadReferenceData(
  directory = REFERENCE_DATA_DIR,
): ReferenceData {
  return deepFreeze({
    sectors: readReferenceFile(directory, 'sectors.json', sectorsSchema),
    // Optional: without groups.json no group cap applies.
    groups: existsSync(join(directory, 'groups.json'))
      ? readReferenceFile(directory, 'groups.json', groupsSchema)
      : {},
    events: readReferenceFile(directory, 'events.json', eventsSchema),
    asmGsm: readReferenceFile(directory, 'asm-gsm.json', asmGsmSchema),
  });
}

let loaded: ReferenceData | undefined;
export function getReferenceData(): ReferenceData {
  loaded ??= loadReferenceData();
  return loaded;
}
