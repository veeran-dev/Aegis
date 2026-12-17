import {
  BadGatewayException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { get } from 'https';
import { DalalEnvelope, isObject } from './fundamental.types';

const TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;
const BASE_URL = 'https://mcp.dalalos.in';

class DalalosHttpError extends Error {
  constructor(readonly statusCode: number | undefined) {
    super(`DalalOS returned HTTP ${statusCode ?? 'unknown'}`);
  }
}

function parseEnvelope(value: unknown): DalalEnvelope {
  if (!isObject(value) || value.status !== 'success') {
    throw new Error('DalalOS returned an error or invalid envelope');
  }
  if (
    typeof value.stale !== 'boolean' ||
    (value.data !== null && !isObject(value.data))
  ) {
    throw new Error('DalalOS returned an invalid data envelope');
  }
  return {
    status: 'success',
    data: value.data,
    source: typeof value.source === 'string' ? value.source : null,
    as_of: typeof value.as_of === 'string' ? value.as_of : null,
    cached_at: typeof value.cached_at === 'string' ? value.cached_at : null,
    stale: value.stale,
    reason_code:
      typeof value.reason_code === 'string' ? value.reason_code : null,
    freshness: value.freshness ?? null,
    meta: value.meta ?? null,
    exchange_prices:
      typeof value.exchange_prices === 'string' ? value.exchange_prices : null,
  };
}

@Injectable()
export class DalalosClient {
  private readonly logger = new Logger(DalalosClient.name);

  private apiKey(): string {
    const key = process.env.DALALOS_API_KEY?.trim();
    if (!key) {
      throw new ServiceUnavailableException(
        'DALALOS_API_KEY is not configured',
      );
    }
    return key;
  }

  async rest(identifier: string, route: 'financials' | 'report') {
    const apiKey = this.apiKey();
    const suffix = route === 'financials' ? '?period_type=annual&limit=5' : '';
    const url = `${BASE_URL}/v1/stocks/${encodeURIComponent(
      identifier,
    )}/${route}${suffix}`;
    try {
      const payload = await new Promise<unknown>((resolve, reject) => {
        const request = get(
          url,
          { headers: { Authorization: `Bearer ${apiKey}` } },
          (response) => {
            if (response.statusCode !== 200) {
              response.resume();
              reject(new DalalosHttpError(response.statusCode));
              return;
            }
            const chunks: Buffer[] = [];
            let size = 0;
            response.on('data', (chunk: Buffer) => {
              size += chunk.length;
              if (size > MAX_RESPONSE_BYTES) {
                response.destroy(new Error('DalalOS response exceeds limit'));
              } else {
                chunks.push(chunk);
              }
            });
            response.on('error', reject);
            response.on('end', () => {
              try {
                resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
              } catch {
                reject(new Error('DalalOS returned invalid JSON'));
              }
            });
          },
        );
        request.setTimeout(TIMEOUT_MS, () =>
          request.destroy(new Error('DalalOS REST timed out')),
        );
        const deadline = setTimeout(
          () => request.destroy(new Error('DalalOS REST timed out')),
          TIMEOUT_MS,
        );
        request.on('close', () => clearTimeout(deadline));
        request.on('error', reject);
      });
      return parseEnvelope(payload);
    } catch (error) {
      const status =
        error instanceof DalalosHttpError
          ? ` (HTTP ${error.statusCode ?? 'unknown'})`
          : '';
      this.logger.error(`DalalOS REST ${route} failed${status}`);
      throw new BadGatewayException(
        `DalalOS ${route} request failed${status}.`,
      );
    }
  }

  async shareholding(identifier: string): Promise<DalalEnvelope> {
    const apiKey = this.apiKey();
    const client = new Client({ name: 'fundamental-analysis', version: '1.0' });
    try {
      const transport = new StreamableHTTPClientTransport(
        new URL(`${BASE_URL}/mcp`),
        {
          requestInit: {
            headers: { Authorization: `Bearer ${apiKey}` },
          },
        },
      );
      await client.connect(transport, { timeout: TIMEOUT_MS });
      const result = await client.callTool(
        {
          name: 'get_shareholding',
          arguments: { query: identifier, limit: 8 },
        },
        undefined,
        { timeout: TIMEOUT_MS },
      );
      if (result.isError) throw new Error('DalalOS MCP tool returned an error');
      if (isObject(result.structuredContent)) {
        return parseEnvelope(result.structuredContent);
      }
      const content = result.content;
      const text = Array.isArray(content)
        ? content.find(
            (item: unknown) =>
              isObject(item) &&
              item.type === 'text' &&
              typeof item.text === 'string',
          )
        : undefined;
      if (!isObject(text) || typeof text.text !== 'string') {
        throw new Error('DalalOS MCP returned no JSON content');
      }
      return parseEnvelope(JSON.parse(text.text));
    } catch {
      this.logger.error('DalalOS MCP shareholding failed');
      throw new BadGatewayException('DalalOS shareholding request failed.');
    } finally {
      await client.close();
    }
  }
}
