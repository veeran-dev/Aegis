import { picksConfig } from '../config/picks';
import { NSE_RSS_HEADERS } from '../shared/rss';

export interface Company {
  symbol: string;
  name: string;
  industry: string;
}

/** Splits one CSV line; NSE quotes names that contain a comma. */
function cells(line: string): string[] {
  return [...line.matchAll(/("([^"]*)"|[^,]*)(,|$)/g)].map((m) =>
    (m[2] ?? m[1]).trim(),
  );
}

/** NSE's index list: company name, industry, symbol, series, ISIN. */
export function parseIndexList(csv: string): Company[] {
  const [header, ...rows] = csv.split(/\r?\n/).filter((l) => l.trim() !== '');
  if (!/^Company Name,Industry,Symbol,/.test(header ?? '')) {
    throw new Error('Index list: unexpected columns');
  }
  return rows.map((line) => {
    const [name, industry, symbol] = cells(line);
    return { name, industry, symbol };
  });
}

/** Stocks with futures and options, from NSE's lot-size file. */
export function parseFoList(csv: string, cfg = picksConfig.universe): string[] {
  const lines = csv.split(/\r?\n/).map(cells);
  // Index contracts come first, then a heading row, then the stocks.
  const start = lines.findIndex((c) => /Individual Securities/i.test(c[0]));
  const symbols = lines
    .slice(start + 1)
    .map((c) => c[1] ?? '')
    .filter((s) => /^[A-Z0-9&-]+$/.test(s));
  if (start < 0 || symbols.length < cfg.minFoStocks) {
    throw new Error('NSE F&O list: unexpected content');
  }
  return [...new Set(symbols)];
}

export async function fetchFoList(
  get: typeof fetch = fetch,
  cfg = picksConfig.universe,
): Promise<string[]> {
  const response = await get(cfg.foListUrl, {
    headers: { ...NSE_RSS_HEADERS, accept: 'text/csv, */*;q=0.8' },
    signal: AbortSignal.timeout(cfg.timeoutMs),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`NSE F&O list returned HTTP ${response.status}`);
  }
  return parseFoList(await response.text(), cfg);
}
