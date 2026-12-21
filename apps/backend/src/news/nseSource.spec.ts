import {
  NseAnnouncementSource,
  parseNseAnnouncements,
  parseNseTime,
} from './nseSource';

describe('NSE announcements', () => {
  it('parses IST timestamps to the right instant', () => {
    expect(parseNseTime('17-Dec-2026 10:15:30')?.toISOString()).toBe(
      '2026-12-17T04:45:30.000Z',
    );
    expect(parseNseTime('garbage')).toBeUndefined();
  });

  describe('NseAnnouncementSource', () => {
    afterEach(() => jest.restoreAllMocks());

    function session(status = 200): Response {
      return new Response('home', {
        status,
        headers: { 'set-cookie': 'session=test; Path=/; HttpOnly' },
      });
    }

    it('releases the home response and reuses its cookie on later polls', async () => {
      const home = session();
      if (!home.body) throw new Error('Expected a home response body');
      const cancel = jest.spyOn(home.body, 'cancel');
      const fetchMock = jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(home)
        .mockResolvedValueOnce(new Response('[]'))
        .mockResolvedValueOnce(new Response('[]'));
      const source = new NseAnnouncementSource();

      await source.fetch();
      await source.fetch();

      expect(cancel).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(fetchMock).toHaveBeenNthCalledWith(
        2,
        expect.stringContaining('/api/corporate-announcements'),
        expect.objectContaining({
          headers: expect.objectContaining({ cookie: 'session=test' }),
        }),
      );
    });

    it.each(['session', 'announcements'] as const)(
      'identifies a %s timeout and recovers on the next poll',
      async (stage) => {
        const timeout = new DOMException('operation timed out', 'TimeoutError');
        const fetchMock = jest.spyOn(globalThis, 'fetch');
        if (stage === 'announcements')
          fetchMock.mockResolvedValueOnce(session());
        fetchMock.mockRejectedValueOnce(timeout);
        if (stage === 'session') fetchMock.mockResolvedValueOnce(session());
        fetchMock.mockResolvedValueOnce(new Response('[]'));
        const source = new NseAnnouncementSource();

        await expect(source.fetch()).rejects.toThrow(
          `NSE ${stage} request timed out after 15000ms`,
        );
        await expect(source.fetch()).resolves.toEqual([]);
      },
    );

    it.each([401, 403, 503])(
      'rejects a failed session HTTP %s without requesting announcements',
      async (status) => {
        const fetchMock = jest
          .spyOn(globalThis, 'fetch')
          .mockResolvedValueOnce(session(status));

        await expect(new NseAnnouncementSource().fetch()).rejects.toThrow(
          `NSE session returned HTTP ${status}`,
        );
        expect(fetchMock).toHaveBeenCalledTimes(1);
      },
    );

    it('rejects a session without cookies instead of issuing an unauthenticated request', async () => {
      const fetchMock = jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response('home'));

      await expect(new NseAnnouncementSource().fetch()).rejects.toThrow(
        'NSE session returned no cookies',
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('refreshes the cookie and retries once when the API rejects the session', async () => {
      const fetchMock = jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(session())
        .mockResolvedValueOnce(new Response(null, { status: 403 }))
        .mockResolvedValueOnce(session())
        .mockResolvedValueOnce(new Response('[]', { status: 403 }));

      await expect(new NseAnnouncementSource().fetch()).rejects.toThrow(
        'NSE returned HTTP 403',
      );
      expect(fetchMock).toHaveBeenCalledTimes(4);
    });
  });

  it('maps rows, skips malformed ones and gives stable ids', () => {
    const rows = [
      {
        symbol: 'TCS',
        desc: 'Award of order',
        attchmntText: 'Won Rs 100 crore',
        an_dt: '17-Dec-2026 10:15:30',
        sm_name: 'Tata Consultancy',
      },
      { symbol: 'INFY', desc: 'x', an_dt: 'bad date' },
      { desc: 'no symbol', an_dt: '17-Dec-2026 10:15:30' },
    ];

    const first = parseNseAnnouncements(rows);
    const second = parseNseAnnouncements(rows);

    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({
      symbol: 'TCS',
      exchange: 'NSE',
      subject: 'Award of order',
      body: 'Won Rs 100 crore',
    });
    expect(first[0].id).toBe(second[0].id);
    expect(parseNseAnnouncements({ not: 'an array' })).toEqual([]);
  });
});
