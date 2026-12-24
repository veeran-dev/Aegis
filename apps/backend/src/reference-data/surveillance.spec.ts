import { fetchSurveillance, parseSurveillance } from './surveillance';

const HEADER =
  'ScripCode,Symbol,GSM,Long_Term_Additional_Surveillance_Measure (Long Term ASM),' +
  'Short_Term_Additional_Surveillance_Measure (Short Term ASM),ESM';
const file = (...rows: string[]) =>
  [
    HEADER,
    ...rows,
    ...Array.from({ length: 1_000 }, (_, i) => `NA,CLEAN${i},100,100,100,100`),
  ].join('\r\n');

describe('parseSurveillance', () => {
  it('lists GSM and ASM stocks, stage 0 included, and nothing else', () => {
    expect(
      parseSurveillance(
        file(
          'NA,SHORT,100,100,1,100',
          'NA,GSMZERO,0,100,100,100',
          'NA,M&M-LONG,100,4,100,100',
          'NA,ONLYESM,100,100,100,1',
        ),
      ),
    ).toEqual(['NSE:GSMZERO', 'NSE:M&M-LONG', 'NSE:SHORT']);
  });

  it.each([
    ['a missing column', file('NA,A,1,100,100,100').replace('GSM', 'X')],
    ['a cut-off file', `${HEADER}\nNA,A,1,100,100,100`],
    ['a blank stage', file('NA,A,,100,100,100')],
    ['a short row', file('NA,A,1,100,100')],
    ['no listed stock', file()],
    ['a web page', '<!DOCTYPE html>'],
  ])('refuses %s', (_, csv) => {
    expect(() => parseSurveillance(csv)).toThrow('NSE surveillance file');
  });
});

describe('fetchSurveillance', () => {
  const answer = (status: number, body = '') => new Response(body, { status });

  it('goes back over days without a file and keeps the file date', async () => {
    const get = jest
      .fn()
      .mockResolvedValueOnce(answer(404))
      .mockResolvedValueOnce(answer(404))
      .mockResolvedValueOnce(answer(200, file('NA,A,1,100,100,100')));

    expect(await fetchSurveillance('2027-01-02', get)).toEqual({
      asOf: '2026-12-31',
      symbols: ['NSE:A'],
    });
    expect(get.mock.calls.map(([url]) => String(url).slice(-10))).toEqual([
      '020127.csv',
      '010127.csv',
      '311226.csv',
    ]);
  });

  it('fails instead of using an older file when NSE refuses', async () => {
    const refused = jest.fn().mockResolvedValue(answer(403));
    await expect(fetchSurveillance('2026-12-24', refused)).rejects.toThrow(
      'HTTP 403',
    );
    expect(refused).toHaveBeenCalledTimes(1);
  });

  it('gives up after ten days without a file', async () => {
    const none = jest.fn(async () => answer(404));
    await expect(fetchSurveillance('2026-12-24', none)).rejects.toThrow(
      'none found',
    );
  });
});
