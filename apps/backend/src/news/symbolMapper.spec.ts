import { normaliseCompanyName, SymbolMapper } from './symbolMapper';

describe('SymbolMapper', () => {
  it('normalises company names across sources', () => {
    expect(normaliseCompanyName('Mahindra & Mahindra Ltd.')).toBe(
      normaliseCompanyName('MAHINDRA AND MAHINDRA LIMITED'),
    );
    expect(normaliseCompanyName('The Indian Hotels Company Limited')).toBe(
      'indian hotels company',
    );
  });

  it('maps by exchange symbol first, then by company name', () => {
    const mapper = new SymbolMapper(['NSE:TCS']);
    mapper.add(['NSE:HAL', 'NSE:M&M'], {
      'NSE:HAL': 'Hindustan Aeronautics Limited',
      'NSE:M&M': 'Mahindra & Mahindra Limited',
    });

    expect(mapper.map('tcs')).toBe('NSE:TCS');
    expect(mapper.map('', 'Hindustan Aeronautics Ltd')).toBe('NSE:HAL');
    expect(mapper.map('', 'Mahindra and Mahindra Limited')).toBe('NSE:M&M');
    // An unknown symbol still falls back to the name.
    expect(mapper.map('XYZ', 'Hindustan Aeronautics Limited')).toBe('NSE:HAL');
  });

  it('ignores companies it was not given', () => {
    const mapper = new SymbolMapper(['NSE:TCS']);
    expect(mapper.map('', 'HFCL Limited')).toBeUndefined();
    expect(mapper.map('SBIPVTBNK')).toBeUndefined();
    expect(mapper.size).toBe(1);
  });
});
