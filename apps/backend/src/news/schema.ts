import { z } from 'zod';
import { newsConfig, type NewsConfig } from '../config/news';

export const LlmNewsSchema = z.object({
  category: z.enum([
    'RESULTS',
    'ORDER_WIN',
    'LEGAL',
    'REGULATORY',
    'MANAGEMENT',
    'CORPORATE_ACTION',
    'DEAL',
    'RATING',
    'OTHER',
  ]),
  sentiment: z.number().min(-1).max(1),
  impact: z.enum(['LOW', 'MEDIUM', 'HIGH']),
  confidence: z.number().min(0).max(1),
  key_facts: z.array(z.string()),
  summary: z.string(),
});

export type LlmNews = z.infer<typeof LlmNewsSchema>;

/**
 * The same shape for the API, which then holds the model to it. The API does
 * not accept number ranges or lengths, so `parseLlmNews` still checks those.
 */
export const LLM_NEWS_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: Object.keys(LlmNewsSchema.shape),
  properties: {
    category: { type: 'string', enum: LlmNewsSchema.shape.category.options },
    sentiment: { type: 'number' },
    impact: { type: 'string', enum: LlmNewsSchema.shape.impact.options },
    confidence: { type: 'number' },
    key_facts: { type: 'array', items: { type: 'string' } },
    summary: { type: 'string' },
  },
};

export type ParsedLlmNews =
  | { ok: true; news: LlmNews }
  | { ok: false; reason: string };

const MAX_REASON_CHARS = 300;
const rejected = (reason: string): ParsedLlmNews => ({
  ok: false,
  reason: reason.slice(0, MAX_REASON_CHARS),
});

/**
 * Parses model output (plain JSON or JSON inside a code fence). The fields that
 * decide trades must be valid; the descriptive ones are only trimmed to size.
 */
export function parseLlmNews(
  raw: string,
  limits: Pick<
    NewsConfig['llm'],
    'maxKeyFacts' | 'maxSummaryChars'
  > = newsConfig.llm,
): ParsedLlmNews {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) {
    return rejected(`no complete JSON object in ${raw.length} characters`);
  }
  let json: unknown;
  try {
    json = JSON.parse(raw.slice(start, end + 1));
  } catch (error) {
    return rejected(
      `not valid JSON: ${error instanceof Error ? error.message : error}`,
    );
  }
  const parsed = LlmNewsSchema.safeParse(json);
  if (!parsed.success) {
    return rejected(
      parsed.error.issues
        .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
        .join('; '),
    );
  }
  return {
    ok: true,
    news: {
      ...parsed.data,
      key_facts: parsed.data.key_facts.slice(0, limits.maxKeyFacts),
      summary: parsed.data.summary.slice(0, limits.maxSummaryChars),
    },
  };
}
