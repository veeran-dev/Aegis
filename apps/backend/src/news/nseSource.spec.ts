import { parseNseAnnouncements, parseNseTime } from './nseSource';

describe('NSE announcements', () => {
  it('parses IST timestamps to the right instant', () => {
    expect(parseNseTime('17-Dec-2026 10:15:30')?.toISOString()).toBe(
      '2026-12-17T04:45:30.000Z',
    );
    expect(parseNseTime('garbage')).toBeUndefined();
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
