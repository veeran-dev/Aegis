import { AnthropicClient } from './anthropicClient';

describe('AnthropicClient', () => {
  const request = { system: 's', user: 'u', maxTokens: 10, timeoutMs: 1_000 };
  const reply = (body: object) =>
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify(body)));
  const sent = (spy: jest.SpyInstance) => JSON.parse(spy.mock.calls[0][1].body);
  const client = new AnthropicClient('key', 'model');
  afterEach(() => jest.restoreAllMocks());

  it('sends no output settings when none are asked for', async () => {
    const spy = reply({ content: [{ type: 'text', text: 'ok' }] });
    await expect(client.complete({ ...request, temperature: 0 })).resolves.toBe(
      'ok',
    );
    expect(sent(spy)).toEqual({
      model: 'model',
      max_tokens: 10,
      temperature: 0,
      system: 's',
      messages: [{ role: 'user', content: 'u' }],
    });
  });

  it('sends effort and a schema, and refuses an unfinished answer', async () => {
    const schema = { type: 'object' };
    const text = [{ type: 'text', text: '{}' }];
    const spy = reply({ content: text, stop_reason: 'max_tokens' });
    await expect(
      client.complete({ ...request, effort: 'medium', schema }),
    ).rejects.toThrow('max_tokens');
    expect(sent(spy)).not.toHaveProperty('temperature');
    expect(sent(spy).output_config).toEqual({
      effort: 'medium',
      format: { type: 'json_schema', schema },
    });
  });
});
