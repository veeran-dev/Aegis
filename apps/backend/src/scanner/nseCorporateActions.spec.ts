import {
  NSE_CORPORATE_ACTIONS_RSS,
  NseCorporateActions,
  parseCorporateActions,
} from './nseCorporateActions';

const item = (title: string, description: string) =>
  `<item><title>${title}</title><description>${description}</description></item>`;
const XML = `<rss><channel>${[
  item(
    'Bosch Limited - Ex-Date: 23-Dec-2026',
    'SERIES:EQ |PURPOSE:BONUS 2:1 |FACE VALUE:2 |RECORD DATE:23-Dec-2026',
  ),
  item(
    'Bajaj - Auto Limited - Ex-Date: 05-Jan-2027',
    'SERIES:EQ |PURPOSE:INTERIM DIVIDEND |FACE VALUE:10',
  ),
  item('No Date Limited', 'SERIES:EQ |PURPOSE:BONUS 1:1'),
  item('Bad Month Limited - Ex-Date: 01-Xyz-2026', 'PURPOSE:BONUS 1:1'),
  item('No Purpose Limited - Ex-Date: 01-Jan-2027', 'SERIES:EQ'),
].join('')}</channel></rss>`;

describe('parseCorporateActions', () => {
  it('reads company, ex-date and purpose, skipping broken items', () => {
    expect(parseCorporateActions(XML)).toEqual([
      {
        companyName: 'Bosch Limited',
        exDate: '2026-12-23',
        purpose: 'BONUS 2:1',
      },
      {
        companyName: 'Bajaj - Auto Limited',
        exDate: '2027-01-05',
        purpose: 'INTERIM DIVIDEND',
      },
    ]);
  });
});

describe('NseCorporateActions', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  it('fetches the NSE feed', async () => {
    const fetchMock = jest.fn().mockResolvedValue(new Response(XML));
    global.fetch = fetchMock as unknown as typeof fetch;
    await expect(new NseCorporateActions().fetch()).resolves.toHaveLength(2);
    expect(fetchMock.mock.calls[0][0]).toBe(NSE_CORPORATE_ACTIONS_RSS);
  });

  it('fails loudly when NSE refuses', async () => {
    global.fetch = jest.fn(
      async () => new Response('', { status: 403 }),
    ) as unknown as typeof fetch;
    await expect(new NseCorporateActions().fetch()).rejects.toThrow(
      'NSE corporate actions RSS',
    );
  });
});
