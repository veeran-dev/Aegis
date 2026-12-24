import { NSE_RSS_HEADERS } from '../shared/rss';

/** NSE's daily surveillance file; "%s" is the date as DDMMYY. */
const FILE_URL = 'https://nsearchives.nseindia.com/content/cm/REG1_IND%s.csv';
const FETCH_TIMEOUT_MS = 30_000;
/** Covers a weekend plus holidays. */
const LOOKBACK_DAYS = 10;
/** The file lists every NSE stock (about 3,600); far fewer means it is cut off. */
const MIN_ROWS = 1_000;
/** NSE's code for "not under this measure"; 0 is a real stage. */
const NOT_LISTED = '100';
const MEASURES = [/^GSM$/, /\(Long Term ASM\)$/, /\(Short Term ASM\)$/];
const SYMBOL = /^[A-Z0-9&._-]+$/;
const DAY_MS = 86_400_000;

/** Content of data-ref/asm-gsm.json. */
export interface SurveillanceList {
  /** Date of the NSE file, published in the evening for the next session. */
  asOf: string;
  symbols: string[];
}

/**
 * Stocks under GSM, long-term ASM or short-term ASM. Throws on anything
 * unexpected: a wrong list must never replace a good one.
 */
export function parseSurveillance(csv: string): string[] {
  const [header, ...rows] = csv
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .map((line) => line.split(',').map((cell) => cell.trim()));
  const column = (name: RegExp) => {
    const at = (header ?? []).findIndex((cell) => name.test(cell));
    if (at < 0) throw new Error(`NSE surveillance file: no column ${name}`);
    return at;
  };
  const symbolAt = column(/^Symbol$/);
  const measuresAt = MEASURES.map(column);
  if (rows.length < MIN_ROWS) {
    throw new Error(`NSE surveillance file: only ${rows.length} rows`);
  }
  const listed = new Set<string>();
  for (const row of rows) {
    const symbol = row[symbolAt];
    const stages = measuresAt.map((at) => row[at]);
    if (
      row.length !== header.length ||
      !SYMBOL.test(symbol) ||
      stages.some((stage) => !/^\d+$/.test(stage))
    ) {
      throw new Error(`NSE surveillance file: invalid row for "${symbol}"`);
    }
    if (stages.some((stage) => stage !== NOT_LISTED)) {
      listed.add(`NSE:${symbol}`);
    }
  }
  if (listed.size === 0) {
    throw new Error('NSE surveillance file: no stock is listed');
  }
  return [...listed].sort();
}

/** Newest file up to `today` (IST date); days without one are skipped. */
export async function fetchSurveillance(
  today: string,
  get: typeof fetch = fetch,
): Promise<SurveillanceList> {
  for (let back = 0; back <= LOOKBACK_DAYS; back += 1) {
    const asOf = new Date(Date.parse(`${today}T00:00:00Z`) - back * DAY_MS)
      .toISOString()
      .slice(0, 10);
    const [year, month, day] = asOf.split('-');
    const response = await get(
      FILE_URL.replace('%s', `${day}${month}${year.slice(2)}`),
      {
        headers: { ...NSE_RSS_HEADERS, accept: 'text/csv, */*;q=0.8' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      },
    );
    if (response.status === 404) {
      await response.body?.cancel();
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`NSE surveillance file: HTTP ${response.status}`);
    }
    return { asOf, symbols: parseSurveillance(await response.text()) };
  }
  throw new Error(
    `NSE surveillance file: none found in the ${LOOKBACK_DAYS} days to ${today}`,
  );
}
