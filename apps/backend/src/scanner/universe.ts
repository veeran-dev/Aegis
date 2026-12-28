import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

/** Candidates for the day, with an industry per stock when known. */
export interface Universe {
  source: 'NIFTY100' | 'NIFTY500' | 'FNO' | 'WATCHLIST';
  symbols: string[];
  /** "NSE:SYMBOL" -> industry/sector, for the per-sector cap. */
  sectors: Record<string, string>;
  /** "NSE:SYMBOL" -> company name, when the source has it (for news matching). */
  names?: Record<string, string>;
  /** Set when the source looks out of date. */
  warning?: string;
}

export interface UniverseProvider {
  load(): Promise<Universe>;
}

const SYMBOL = /^[A-Z0-9&._-]+$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Splits one CSV line, honouring double-quoted fields. */
function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      out.push(field.trim());
      field = '';
    } else {
      field += ch;
    }
  }
  out.push(field.trim());
  return out;
}

/**
 * Parses NSE's index constituents CSV ("Company Name, Industry, Symbol,
 * Series, ISIN Code"). Keeps EQ-series rows with a valid symbol. Throws on a
 * file without the expected columns.
 */
export function parseConstituentsCsv(text: string): {
  symbols: string[];
  sectors: Record<string, string>;
  names: Record<string, string>;
} {
  const lines = text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '');
  if (lines.length === 0) throw new Error('empty constituents file');
  const header = splitCsvLine(lines[0]).map((h) => h.toLowerCase());
  const symbolCol = header.indexOf('symbol');
  const industryCol = header.indexOf('industry');
  const seriesCol = header.indexOf('series');
  const nameCol = header.indexOf('company name');
  if (symbolCol < 0) throw new Error('constituents file has no Symbol column');

  const symbols: string[] = [];
  const sectors: Record<string, string> = {};
  const names: Record<string, string> = {};
  for (const line of lines.slice(1)) {
    const cells = splitCsvLine(line);
    const raw = (cells[symbolCol] ?? '').toUpperCase();
    const series =
      seriesCol >= 0 ? (cells[seriesCol] ?? '').toUpperCase() : 'EQ';
    if (!SYMBOL.test(raw) || series !== 'EQ') continue;
    const symbol = `NSE:${raw}`;
    if (symbols.includes(symbol)) continue;
    symbols.push(symbol);
    const industry = industryCol >= 0 ? cells[industryCol] : '';
    if (industry) sectors[symbol] = industry.toUpperCase();
    const name = nameCol >= 0 ? cells[nameCol] : '';
    if (name) names[symbol] = name;
  }
  return { symbols, sectors, names };
}

/** An index's stocks from NSE's constituents CSV in data-ref/ (Nifty 100 by default). */
export class Nifty100CsvUniverse implements UniverseProvider {
  constructor(
    private readonly path: string,
    private readonly now: () => Date,
    private readonly maxAgeDays: number,
    private readonly index: 'NIFTY100' | 'NIFTY500' = 'NIFTY100',
  ) {}

  static inDirectory(
    directory: string,
    file: string,
    now: () => Date,
    maxAgeDays: number,
    index: 'NIFTY100' | 'NIFTY500' = 'NIFTY100',
  ): Nifty100CsvUniverse {
    return new Nifty100CsvUniverse(
      join(directory, file),
      now,
      maxAgeDays,
      index,
    );
  }

  async load(): Promise<Universe> {
    const [text, info] = await Promise.all([
      readFile(this.path, 'utf8'),
      stat(this.path),
    ]);
    const { symbols, sectors, names } = parseConstituentsCsv(text);
    if (symbols.length < 50) {
      throw new Error(
        `${this.path} lists only ${symbols.length} stocks; expected about 100`,
      );
    }
    const ageDays = (this.now().getTime() - info.mtime.getTime()) / DAY_MS;
    return {
      source: this.index,
      symbols,
      sectors,
      names,
      ...(ageDays > this.maxAgeDays
        ? {
            warning: `${this.index.replace(
              'NIFTY',
              'Nifty ',
            )} constituents file is ${Math.floor(
              ageDays,
            )} days old; download the current one from niftyindices.com`,
          }
        : {}),
    };
  }
}

/** Source of F&O underlyings (the Kite NFO instrument list in production). */
export interface FnoSource {
  /** NSE stock symbols ("NSE:SYMBOL") that have futures on NFO. */
  fnoUnderlyings(): Promise<string[]>;
}

/** Stocks with futures on NFO; sectors come from `sectors` when known. */
export class FnoUniverse implements UniverseProvider {
  constructor(
    private readonly source: FnoSource,
    private readonly sectors: () => Promise<Record<string, string>>,
  ) {}

  async load(): Promise<Universe> {
    const symbols = [...new Set(await this.source.fnoUnderlyings())].sort();
    if (symbols.length < 50) {
      throw new Error(`only ${symbols.length} F&O stocks found`);
    }
    let sectors: Record<string, string> = {};
    try {
      sectors = await this.sectors();
    } catch {
      // Sectors are optional for F&O; unknown sectors are not capped.
    }
    return { source: 'FNO', symbols, sectors };
  }
}
