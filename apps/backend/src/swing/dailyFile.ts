import { parsePurpose } from './corporateActions';
import type { DailyFile, SwingAction, SwingBar, SymbolRename } from './types';
import { readZip } from './zip';

const SERIES = new Set(['EQ', 'BE']);
/** A normal file has more than 2,000 shares; far fewer means it is cut off. */
const MIN_BARS = 500;
const MONTHS = 'JANFEBMARAPRMAYJUNJULAUGSEPOCTNOVDEC';

function csv(text: string): string[][] {
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .map((line) => line.split(',').map((cell) => cell.trim()));
}

function columns(header: string[], names: string[]): number[] {
  return names.map((name) => {
    const at = header.indexOf(name);
    if (at < 0) throw new Error(`NSE daily file: no column ${name}`);
    return at;
  });
}

/** "24/12/2020" or "2026-12-24" as YYYY-MM-DD. */
function isoDate(text: string): string | undefined {
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text);
  return match ? `${match[3]}-${match[2]}-${match[1]}` : undefined;
}

export function parseBars(text: string): SwingBar[] {
  const [header, ...rows] = csv(text);
  const [series, symbol, open, high, low, close, value] = columns(
    header ?? [],
    [
      'SERIES',
      'SYMBOL',
      'OPEN_PRICE',
      'HIGH_PRICE',
      'LOW_PRICE',
      'CLOSE_PRICE',
      'NET_TRDVAL',
    ],
  );
  const bars = new Map<string, SwingBar>();
  for (const row of rows) {
    // A comma inside the company name would shift the columns.
    if (row.length !== header.length || !SERIES.has(row[series])) continue;
    const bar: SwingBar = {
      symbol: row[symbol],
      open: Number(row[open]),
      high: Number(row[high]),
      low: Number(row[low]),
      close: Number(row[close]),
      turnover: Number(row[value]),
    };
    const prices = [bar.open, bar.high, bar.low, bar.close];
    if (prices.every((p) => Number.isFinite(p) && p > 0) && bar.turnover >= 0) {
      if (!bars.has(bar.symbol)) bars.set(bar.symbol, bar);
    }
  }
  return [...bars.values()];
}

export function parseActions(text: string): SwingAction[] {
  const [header, ...rows] = csv(text);
  if (!header) return [];
  const [series, symbol, ex, purposeAt] = columns(header, [
    'SERIES',
    'SYMBOL',
    'EX_DT',
    'PURPOSE',
  ]);
  const actions: SwingAction[] = [];
  for (const row of rows) {
    const exDate = isoDate(row[ex] ?? '');
    if (!SERIES.has(row[series]) || !exDate) continue;
    const purpose = (row[purposeAt] ?? '').replace(/\s+/g, ' ');
    const parsed = parsePurpose(purpose);
    if (parsed)
      actions.push({ symbol: row[symbol], exDate, purpose, ...parsed });
  }
  return actions;
}

/** Reads NSE's daily "PR" archive: prices, ETFs and coming corporate actions. */
export function parseDailyArchive(archive: Buffer, date: string): DailyFile {
  const [year, month, day] = date.split('-');
  const stamps = [`${day}${month}${year}`, `${day}${month}${year.slice(2)}`];
  const files = readZip(archive, (name) => /^(pd|bc|etf)\d+\.csv$/i.test(name));
  const text = (kind: string): string => {
    const found = [...files].find(([name]) =>
      stamps.some((s) => name.toLowerCase() === `${kind}${s}.csv`),
    );
    if (!found) throw new Error(`NSE file of ${date} has no ${kind} part`);
    return found[1].toString('latin1');
  };
  const bars = parseBars(text('pd'));
  if (bars.length < MIN_BARS) {
    throw new Error(`NSE file of ${date} has only ${bars.length} shares`);
  }
  const [etfHeader, ...etfRows] = csv(text('etf'));
  const [etfSymbol] = columns(etfHeader ?? [], ['SYMBOL']);
  return {
    date,
    bars,
    etfs: etfRows.map((row) => row[etfSymbol]),
    actions: parseActions(text('bc')),
  };
}

/** NSE's symbolchange.csv: "company,OLD,NEW,19-FEB-2025". */
export function parseRenames(text: string): SymbolRename[] {
  const renames: SymbolRename[] = [];
  for (const row of csv(text)) {
    const [from, to, when] = row.slice(-3);
    const match = /^(\d{2})-([A-Z]{3})-(\d{4})$/.exec(
      (when ?? '').toUpperCase(),
    );
    const month = match ? MONTHS.indexOf(match[2]) : -1;
    if (!match || month < 0 || month % 3 !== 0 || !from || !to || from === to) {
      continue;
    }
    const mm = String(month / 3 + 1).padStart(2, '0');
    renames.push({ from, to, date: `${match[3]}-${mm}-${match[1]}` });
  }
  return renames.sort((a, b) => a.date.localeCompare(b.date));
}
