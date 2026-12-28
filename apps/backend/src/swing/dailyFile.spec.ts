import { crc32, deflateRawSync } from 'node:zlib';
import { parseActions, parseDailyArchive, parseRenames } from './dailyFile';

/** Smallest valid zip with deflated files. */
function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text);
    const body = deflateRawSync(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(crc32 ? crc32(raw) : 0, 16);
    entry.writeUInt32LE(body.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(local, Buffer.from(name), body);
    central.push(entry, Buffer.from(name));
    offset += 30 + name.length + body.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const PD =
  'MKT,SERIES,SYMBOL,SECURITY,PREV_CL_PR,OPEN_PRICE,HIGH_PRICE,LOW_PRICE,CLOSE_PRICE,NET_TRDVAL,NET_TRDQTY,IND_SEC,CORP_IND,TRADES,HI_52_WK,LO_52_WK';
const BC =
  'SERIES,SYMBOL,SECURITY,RECORD_DT,BC_STRT_DT,BC_END_DT,EX_DT,ND_STRT_DT,ND_END_DT,PURPOSE';
const ETF = 'MARKET,SERIES,SYMBOL,SECURITY,CLOSE PRICE';
const share = (symbol: string, series = 'EQ') =>
  `N,${series},${symbol},Name, 10.00, 11.00, 12.00, 9.00, 10.50,1000.00,100, , ,5, 1, 1`;
const many = Array.from({ length: 500 }, (_, i) => share(`S${i}`));
const archive = (rows: string[], stamp = '24122026') =>
  zip({
    [`pd${stamp}.csv`]: [PD, ...rows].join('\n'),
    [`bc${stamp}.csv`]: `${BC}\nEQ,S1,x,2026-12-28,,,2026-12-28,,,BONUS 1:1`,
    [`etf${stamp}.csv`]: `${ETF}\nN,EQ,S2,x,1`,
    'readme.txt': 'x',
  });

describe('NSE daily file', () => {
  it('reads prices, ETFs and actions; other series are left out', () => {
    const rows = [
      ...many,
      share('DEBT', 'N1'),
      'Y, , ,Nifty 50, 1, 1, 1, 1, 1,1,1,Y, ,1, 1, 1',
    ];
    const file = parseDailyArchive(archive(rows), '2026-12-24');
    expect(file.bars).toHaveLength(500);
    expect(file.bars[0]).toEqual({
      symbol: 'S0',
      open: 11,
      high: 12,
      low: 9,
      close: 10.5,
      turnover: 1000,
    });
    expect(file.etfs).toEqual(['S2']);
    expect(file.actions).toEqual([
      {
        symbol: 'S1',
        exDate: '2026-12-28',
        purpose: 'BONUS 1:1',
        kind: 'RATIO',
        factor: 0.5,
      },
    ]);
  });

  it('refuses another day, a cut-off file and something that is no zip', () => {
    expect(() => parseDailyArchive(archive(many), '2026-12-23')).toThrow('pd');
    expect(() =>
      parseDailyArchive(archive(many.slice(0, 20)), '2026-12-24'),
    ).toThrow('only 20 shares');
    expect(() =>
      parseDailyArchive(Buffer.from('<html>blocked</html>'), '2026-12-24'),
    ).toThrow('not a zip');
  });

  it('reads both date styles of the actions file', () => {
    const rows = [
      'BE,A,x, , , ,15/12/2020, , ,BONUS 2:1   ',
      'EQ,B,x,,,,,,,BONUS 2:1',
    ];
    expect(parseActions([BC, ...rows].join('\n'))).toEqual([
      expect.objectContaining({ symbol: 'A', exDate: '2020-12-15' }),
    ]);
  });

  it('reads renames, also with a comma in the company name', () => {
    expect(
      parseRenames('Zomato, Limited,ZOMATO,ETERNAL,09-APR-2025\nbad line'),
    ).toEqual([{ from: 'ZOMATO', to: 'ETERNAL', date: '2025-04-09' }]);
  });
});
