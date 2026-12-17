import {
  BadGatewayException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { DalalosClient } from './dalalos.client';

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

  it('reports a missing API key before connecting', async () => {
    delete process.env.DALALOS_API_KEY;
    await expect(
      new DalalosClient().shareholding('TCS'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(mockConnect).not.toHaveBeenCalled();
  });
});
