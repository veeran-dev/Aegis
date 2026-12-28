import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { candleFile, lastDays } from '../../test/factories/candleFile';
import { formatIst } from '../clock/ist';
import { CandleDays, mergeCandleFiles, readCandleFolder } from './candleDays';

const DATE = '2026-12-22';
const STOCK = 'NSE:TCS';
const INDEX = 'NSE:NIFTY 50';

describe('CandleDays', () => {
  it('offers only days with enough earlier sessions, newest first', async () => {
    const days = await new CandleDays(candleFile(DATE, [STOCK], 12)).list();
    // 12 sessions: the 11th and 12th have at least 10 before them.
    expect(days.map((d) => d.date)).toEqual(lastDays(DATE, 2).reverse());
    expect(days[0].instruments.map((i) => i.symbol)).toEqual([INDEX, STOCK]);
  });

  it('skips a short session and a stock without candles that day', async () => {
    const file = candleFile(DATE, [STOCK, 'NSE:INFY'], 13);
    const [, before] = lastDays(DATE, 2).reverse();
    file[INDEX].min[before] = file[INDEX].min[before].slice(0, 60);
    delete file['NSE:INFY'].min[DATE];
    const days = await new CandleDays(file).list();
    expect(days.map((d) => d.date)).not.toContain(before);
    expect(days[0].instruments.map((i) => i.symbol)).toEqual([INDEX, STOCK]);
    await expect(new CandleDays(file).load(DATE, ['NSE:INFY'])).rejects.toThrow(
      'No candles on 2026-12-22 for NSE:INFY',
    );
  });

  it('never gives a day anything from that day or later as history', async () => {
    const data = await new CandleDays(candleFile(DATE, [STOCK], 12)).load(
      DATE,
      [STOCK],
    );
    expect(data.daily.every((d) => d.tradeDate < DATE)).toBe(true);
    expect(
      data.intraday.every((c) => formatIst(c.start).slice(0, 10) < DATE),
    ).toBe(true);
    // A tick must not reveal the day's final high or low.
    expect(
      [...data.ticks].every(
        (t) => t.quote?.ohlc.high === 0 && t.quote.ohlc.low === 0,
      ),
    ).toBe(true);
  });

  it('plays each minute as four ordered ticks inside its range', async () => {
    const file = candleFile(DATE, [STOCK], 12);
    file[STOCK].min[DATE][0] = ['09:15', 100, 104, 98, 103, 400];
    file[STOCK].min[DATE][1] = ['09:16', 103, 105, 99, 101, 800];
    const { ticks: series } = await new CandleDays(file).load(DATE, [STOCK]);
    const ticks = [...series];
    const stock = ticks.filter((t) => t.instrument === STOCK);
    expect(stock.slice(1, 9).map((t) => t.lastPrice)).toEqual([
      100, 98, 104, 103, 103, 105, 99, 101,
    ]);
    expect(stock[4].quote?.volumeTraded).toBe(400);
    expect(stock[8].quote?.volumeTraded).toBe(1_200);
    const times = ticks.map((t) => Date.parse(t.receivedAt));
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });

  it('holds the last price on a day that stops at 15:15', async () => {
    const file = candleFile(DATE, [STOCK], 12);
    file[STOCK].min[DATE] = file[STOCK].min[DATE].slice(0, 360);
    const close = file[STOCK].min[DATE][359][4];
    const { ticks: series } = await new CandleDays(file).load(DATE, [STOCK]);
    const ticks = [...series];
    const last = ticks.filter((t) => t.instrument === STOCK).pop();
    expect(formatIst(new Date(last?.receivedAt ?? 0)).slice(11, 16)).toBe(
      '15:29',
    );
    expect(last?.lastPrice).toBe(close);
  });
});

describe('candle files', () => {
  let dir: string;
  beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'candles-'))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('merges files; the later one wins for the same day', () => {
    const a = candleFile(DATE, [STOCK], 2);
    const b = candleFile(DATE, [STOCK, 'NSE:INFY'], 1);
    b[STOCK].min[DATE] = [['09:15', 1, 1, 1, 1, 1]];
    const merged = mergeCandleFiles([a, b]);
    expect(Object.keys(merged[STOCK].min)).toHaveLength(2);
    expect(merged[STOCK].min[DATE]).toHaveLength(1);
    expect(merged['NSE:INFY']).toBeDefined();
  });

  it('reads json and json.gz, ignores other files, names a bad one', () => {
    expect(readCandleFolder(join(dir, 'missing'))).toEqual({});
    const file = candleFile(DATE, [STOCK], 1);
    writeFileSync(join(dir, 'a.json.gz'), gzipSync(JSON.stringify(file)));
    writeFileSync(join(dir, 'b.json.gz.part'), 'half');
    expect(readCandleFolder(dir)).toEqual(file);
    writeFileSync(join(dir, 'c.json'), '{"NSE:TCS": []}');
    expect(() => readCandleFolder(dir)).toThrow(
      'c.json is not a simulator candle file',
    );
  });
});
