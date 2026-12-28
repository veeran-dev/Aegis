import { mkdtemp, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REFERENCE_DATA_DIR } from '../config/referenceData';
import {
  FnoUniverse,
  Nifty100CsvUniverse,
  parseConstituentsCsv,
} from './universe';

const header = 'Company Name,Industry,Symbol,Series,ISIN Code';
const row = (symbol: string, industry = 'Information Technology') =>
  `"${symbol} Ltd.",${industry},${symbol},EQ,INE000000000`;

describe('parseConstituentsCsv', () => {
  it("reads NSE's constituents file: symbols with their industry", () => {
    const csv = [
      '\uFEFF' + header,
      row('TCS'),
      '"Mahindra & Mahindra Ltd.",Automobile and Auto Components,M&M,EQ,INE101A01026',
      row('BAJAJ-AUTO', 'Automobile and Auto Components'),
      'Some Bond,Financial Services,XYZ,N1,INE000',
      '',
    ].join('\r\n');
    const { symbols, sectors } = parseConstituentsCsv(csv);
    expect(symbols).toEqual(['NSE:TCS', 'NSE:M&M', 'NSE:BAJAJ-AUTO']);
    expect(sectors['NSE:M&M']).toBe('AUTOMOBILE AND AUTO COMPONENTS');
    expect(sectors['NSE:TCS']).toBe('INFORMATION TECHNOLOGY');
  });

  it('keeps company names for news matching', () => {
    const { names } = parseConstituentsCsv(
      [
        'Company Name,Industry,Symbol,Series,ISIN Code',
        '"Mahindra & Mahindra Ltd.",Automobile and Auto Components,M&M,EQ,INE101A01026',
        'Tata Consultancy Services Ltd.,Information Technology,TCS,EQ,INE467B01029',
      ].join('\n'),
    );
    expect(names).toEqual({
      'NSE:M&M': 'Mahindra & Mahindra Ltd.',
      'NSE:TCS': 'Tata Consultancy Services Ltd.',
    });
  });

  it('the shipped Nifty 100 file gives every stock a name', async () => {
    const universe = await Nifty100CsvUniverse.inDirectory(
      REFERENCE_DATA_DIR,
      'ind_nifty100list.csv',
      () => new Date(),
      100_000,
    ).load();
    expect(Object.keys(universe.names ?? {})).toHaveLength(
      universe.symbols.length,
    );
  });

  it('rejects a file without a Symbol column', () => {
    expect(() => parseConstituentsCsv('Name,Code\nA,1')).toThrow(
      'no Symbol column',
    );
  });
});

describe('Nifty100CsvUniverse', () => {
  async function file(rows: number, ageDays: number) {
    const dir = await mkdtemp(join(tmpdir(), 'universe-'));
    const path = join(dir, 'ind_nifty100list.csv');
    const lines = [header];
    for (let i = 0; i < rows; i += 1) lines.push(row(`STOCK${i}`));
    await writeFile(path, lines.join('\n'));
    const mtime =
      new Date('2026-12-17T00:00:00Z').getTime() - ageDays * 86_400_000;
    await utimes(path, mtime / 1000, mtime / 1000);
    return dir;
  }
  const now = () => new Date('2026-12-17T03:00:00Z');

  it('loads ~100 stocks and warns when the file is old', async () => {
    const fresh = await Nifty100CsvUniverse.inDirectory(
      await file(100, 30),
      'ind_nifty100list.csv',
      now,
      200,
    ).load();
    expect(fresh.symbols).toHaveLength(100);
    expect(fresh.warning).toBeUndefined();

    const old = await Nifty100CsvUniverse.inDirectory(
      await file(100, 250),
      'ind_nifty100list.csv',
      now,
      200,
    ).load();
    expect(old.warning).toMatch(/250 days old/);
  });

  it('reads the shipped Nifty 500 file and names it in the age warning', async () => {
    const shipped = await Nifty100CsvUniverse.inDirectory(
      REFERENCE_DATA_DIR,
      'ind_nifty500list.csv',
      () => new Date(),
      100_000,
      'NIFTY500',
    ).load();
    expect(shipped.source).toBe('NIFTY500');
    // 500 less three REITs and one trade-to-trade stock (no intraday).
    expect(shipped.symbols).toHaveLength(496);

    const old = await Nifty100CsvUniverse.inDirectory(
      await file(100, 250),
      'ind_nifty100list.csv',
      now,
      200,
      'NIFTY500',
    ).load();
    expect(old.warning).toMatch(/^Nifty 500 constituents file is 250 days old/);
  });

  it('refuses a truncated file and a missing one', async () => {
    await expect(
      Nifty100CsvUniverse.inDirectory(
        await file(10, 1),
        'ind_nifty100list.csv',
        now,
        200,
      ).load(),
    ).rejects.toThrow('lists only 10 stocks');
    await expect(
      Nifty100CsvUniverse.inDirectory(
        tmpdir(),
        'missing-file.csv',
        now,
        200,
      ).load(),
    ).rejects.toThrow();
  });
});

describe('FnoUniverse', () => {
  const names = Array.from({ length: 60 }, (_, i) => `NSE:F${i}`);

  it('lists F&O stocks with sectors when available, without failing on missing sectors', async () => {
    const withSectors = await new FnoUniverse(
      { fnoUnderlyings: async () => [...names, names[0]] },
      async () => ({ 'NSE:F1': 'METALS' }),
    ).load();
    expect(withSectors.symbols).toHaveLength(60);
    expect(withSectors.sectors['NSE:F1']).toBe('METALS');

    const noSectors = await new FnoUniverse(
      { fnoUnderlyings: async () => names },
      async () => {
        throw new Error('no csv');
      },
    ).load();
    expect(noSectors.sectors).toEqual({});
  });

  it('refuses an implausibly short F&O list', async () => {
    await expect(
      new FnoUniverse(
        { fnoUnderlyings: async () => ['NSE:A'] },
        async () => ({}),
      ).load(),
    ).rejects.toThrow('only 1 F&O stocks');
  });
});
