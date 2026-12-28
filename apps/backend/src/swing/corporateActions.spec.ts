import { parsePurpose, priceChange } from './corporateActions';
import type { SwingAction } from './types';

const action = (purpose: string): SwingAction => {
  const parsed = parsePurpose(purpose);
  if (!parsed) throw new Error(purpose);
  return { symbol: 'ABC', exDate: '2026-12-02', purpose, ...parsed };
};

describe('parsePurpose', () => {
  it.each([
    ['BONUS 1:1', 1 / 2],
    ['BONUS- 1:2', 2 / 3],
    ['FVSPLT FRM RS 10 TO RS 2', 1 / 5],
    ['FV SPLT FRM RS 2 TO RE 1', 1 / 2],
    ['FVSPLTFRM10TO1', 1 / 10],
    ['BONUS1:1/FVSPLIT10TO5', 1 / 4],
    ['BON 2:1/FVSPLIT RS10TORE1', 1 / 30],
  ])('%s', (purpose, factor) => {
    const parsed = parsePurpose(purpose);
    expect(parsed?.kind).toBe('RATIO');
    expect(parsed?.factor).toBeCloseTo(factor, 10);
  });

  it('knows that a cut-off split has no ratio', () => {
    expect(parsePurpose('FV SPLT FRM RS 10 TO')).toEqual({ kind: 'SPLIT' });
  });

  it.each(['DEMERGER', 'RIGHTS 1:5 @PRM RS 90/-', 'RGHTS 1:5@PRM RS 9'])(
    '%s takes value out of the share',
    (purpose) => expect(parsePurpose(purpose)).toEqual({ kind: 'VALUE' }),
  );

  it.each([
    'INT DIV - RS 8.50 PER SH',
    'AGM/DIV-RS15/SPLDIV-RS15',
    'BONUS NCRPS4:1',
    'BUYBACK',
  ])('%s changes nothing', (purpose) =>
    expect(parsePurpose(purpose)).toBeUndefined(),
  );
});

describe('priceChange', () => {
  it('applies a split and a bonus of the same day together', () => {
    const both = [action('BONUS 1:1'), action('FVSPLT FRM RS 10 TO RS 2')];
    expect(priceChange(both, 1000, 102)).toEqual({
      factor: 0.1,
      effect: 'SHARES',
    });
  });

  it('counts an entry repeated by NSE once', () => {
    const twice = [action('BONUS 1:1'), action('BONUS 1:1')];
    expect(priceChange(twice, 1000, 505).factor).toBe(0.5);
  });

  it('ignores a ratio the open does not confirm, and warns', () => {
    const change = priceChange([action('BONUS 1:1')], 1000, 990);
    expect(change).toMatchObject({ factor: 1, effect: 'NONE' });
    expect(change.warning).toContain('ABC');
  });

  it('finds the ratio of a cut-off split from the open', () => {
    const cut = [action('FV SPLT FRM RS 10 TO')];
    expect(priceChange(cut, 1000, 207).factor).toBeCloseTo(0.2);
  });

  it('uses the open for a demerger, but not for a small move', () => {
    const demerger = [action('DEMERGER')];
    expect(priceChange(demerger, 1000, 800)).toEqual({
      factor: 0.8,
      effect: 'CASH',
    });
    expect(priceChange(demerger, 1000, 930).effect).toBe('NONE');
  });
});
