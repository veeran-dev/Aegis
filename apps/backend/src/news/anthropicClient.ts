import type { LlmClient, LlmRequest } from './ports';

const ENDPOINT = 'https://api.anthropic.com/v1/messages';
const API_VERSION = '2023-06-01';

interface MessagesResponse {
  content?: Array<{ type: string; text?: string }>;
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
        temperature: request.temperature,
        system: request.system,
        messages: [{ role: 'user', content: request.user }],
      }),
    });
    if (!response.ok) {
      throw new Error(`Anthropic API returned HTTP ${response.status}`);
    }
    const body = (await response.json()) as MessagesResponse;
    const text = body.content?.find((part) => part.type === 'text')?.text;
    if (!text) throw new Error('Anthropic API returned no text');
    return text;
  }
}
