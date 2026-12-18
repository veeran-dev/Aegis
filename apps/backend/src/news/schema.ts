import { z } from 'zod';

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
  key_facts: z.array(z.string()).max(5),
  summary: z.string().max(300),
});

export type LlmNews = z.infer<typeof LlmNewsSchema>;

/** Parses model output (plain JSON or JSON inside a code fence); undefined if invalid. */
export function parseLlmNews(raw: string): LlmNews | undefined {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return undefined;
  try {
    const parsed = LlmNewsSchema.safeParse(
      JSON.parse(raw.slice(start, end + 1)),
    );
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
