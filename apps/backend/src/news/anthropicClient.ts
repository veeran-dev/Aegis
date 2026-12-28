import type { LlmClient, LlmRequest } from './ports';

const ENDPOINT = 'https://api.anthropic.com/v1/messages';
const API_VERSION = '2023-06-01';

interface MessagesResponse {
  content?: Array<{ type: string; text?: string }>;
  stop_reason?: string;
}

function outputConfig({ effort, schema }: LlmRequest): object {
  if (!effort && !schema) return {};
  return {
    output_config: {
      ...(effort ? { effort } : {}),
      ...(schema ? { format: { type: 'json_schema', schema } } : {}),
    },
  };
}

/** Claude through the Messages API. The key is sent only as a header, never logged. */
export class AnthropicClient implements LlmClient {
  constructor(
    private readonly apiKey: string,
    private readonly model: string,
  ) {}

  async complete(request: LlmRequest): Promise<string> {
    const response = await fetch(ENDPOINT, {
      method: 'POST',
      signal: AbortSignal.timeout(request.timeoutMs),
      headers: {
        'content-type': 'application/json',
        'x-api-key': this.apiKey,
        'anthropic-version': API_VERSION,
      },
      body: JSON.stringify({
        model: this.model,
        max_tokens: request.maxTokens,
        ...(request.temperature === undefined
          ? {}
          : { temperature: request.temperature }),
        system: request.system,
        messages: [{ role: 'user', content: request.user }],
        ...outputConfig(request),
      }),
    });
    if (!response.ok) {
      throw new Error(`Anthropic API returned HTTP ${response.status}`);
    }
    const body = (await response.json()) as MessagesResponse;
    if (request.schema && body.stop_reason !== 'end_turn') {
      throw new Error(`Anthropic API stopped early: ${body.stop_reason}`);
    }
    const text = body.content?.find((part) => part.type === 'text')?.text;
    if (!text) throw new Error('Anthropic API returned no text');
    return text;
  }
}
