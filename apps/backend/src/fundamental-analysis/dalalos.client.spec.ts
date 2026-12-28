import {
  BadGatewayException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { DalalosClient, DalalosLimitError } from './dalalos.client';

const mockConnect = jest.fn();
const mockCallTool = jest.fn();
const mockClose = jest.fn();

jest.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
  Client: jest.fn().mockImplementation(() => ({
    connect: mockConnect,
    callTool: mockCallTool,
    close: mockClose,
  })),
}));

jest.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', () => ({
  StreamableHTTPClientTransport: jest.fn(),
}));

describe('DalalosClient MCP', () => {
  const originalKey = process.env.DALALOS_API_KEY;
  const response = {
    status: 'success',
    data: { periods: [] },
    source: 'bse-shp',
    stale: false,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.DALALOS_API_KEY = 'test-key';
    mockConnect.mockResolvedValue(undefined);
    mockClose.mockResolvedValue(undefined);
  });

  afterAll(() => {
    if (originalKey === undefined) delete process.env.DALALOS_API_KEY;
    else process.env.DALALOS_API_KEY = originalKey;
  });

  it('calls the shareholding tool and parses its JSON content', async () => {
    mockCallTool.mockResolvedValue({
      content: [{ type: 'text', text: JSON.stringify(response) }],
    });
    const result = await new DalalosClient().shareholding('TCS');
    expect(result.data).toEqual({ periods: [] });
    expect(result.source).toBe('bse-shp');
    expect(mockCallTool).toHaveBeenCalledWith(
      { name: 'get_shareholding', arguments: { query: 'TCS', limit: 8 } },
      undefined,
      { timeout: 15_000 },
    );
    expect(mockClose).toHaveBeenCalledTimes(1);
  });

  it('rejects provider errors and closes the client', async () => {
    mockCallTool.mockResolvedValue({ isError: true, content: [] });
    await expect(
      new DalalosClient().shareholding('TCS'),
    ).rejects.toBeInstanceOf(BadGatewayException);
    expect(mockClose).toHaveBeenCalledTimes(1);
  });

  it('asks for the yearly results with the annual figures', async () => {
    mockCallTool.mockResolvedValue({ structuredContent: response });
    await new DalalosClient().financials('TCS');
    expect(mockCallTool.mock.calls[0][0]).toEqual({
      name: 'get_financials',
      arguments: { query: 'TCS', period_type: 'annual', limit: 5 },
    });
  });

  it.each([
    ['HTTP 429', Object.assign(new Error('x'), { code: 429 }), 'RATE_LIMITED'],
    ['HTTP 402', Object.assign(new Error('x'), { code: 402 }), 'CREDITS_USED'],
  ])('tells a limit from a failure: %s', async (_, error, limit) => {
    mockCallTool.mockRejectedValue(error);
    const failed = new DalalosClient().financials('TCS');
    await expect(failed).rejects.toBeInstanceOf(DalalosLimitError);
    await expect(failed).rejects.toMatchObject({ limit });
  });

  it.each([
    ['rate_limited', 'RATE_LIMITED'],
    ['concurrency_limited', 'RATE_LIMITED'],
    ['quota_exceeded', 'CREDITS_USED'],
  ])('reads the reason code %s from the answer', async (reason_code, limit) => {
    const refusal = { status: 'error', reason_code };
    for (const answer of [
      { structuredContent: refusal },
      { isError: true, structuredContent: refusal },
      { content: [{ type: 'text', text: JSON.stringify(refusal) }] },
    ]) {
      mockCallTool.mockResolvedValue(answer);
      await expect(
        new DalalosClient().shareholding('TCS'),
      ).rejects.toMatchObject({ limit });
    }
  });

  it('reports a missing API key before connecting', async () => {
    delete process.env.DALALOS_API_KEY;
    await expect(
      new DalalosClient().shareholding('TCS'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(mockConnect).not.toHaveBeenCalled();
  });
});
