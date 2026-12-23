/**
 * Company names differ in small ways between sources ("Ltd." / "Limited",
 * "&" / "and", case, punctuation); compare a normalised form.
 */
export function normaliseCompanyName(name: string): string {
  return name
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\b(limited|ltd|the)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Maps an announcement to a trading symbol ("NSE:TCS"), by its exchange
 * symbol or, when the source gives none (the NSE RSS), by company name.
 * Only stocks added here map, so news for other companies is ignored.
 */
export class SymbolMapper {
  private readonly bySymbol = new Map<string, string>();
  private readonly byName = new Map<string, string>();

  constructor(watchlist: readonly string[] = []) {
    this.add(watchlist);
  }

  /**
   * Adds stocks to map (the day's universe, picks, open positions).
   * `names` is "NSE:TCS" -> "Tata Consultancy Services Limited".
   */
  add(
    tradingSymbols: readonly string[],
    names: Readonly<Record<string, string>> = {},
  ): void {
    for (const tradingSymbol of tradingSymbols) {
      const [, symbol] = tradingSymbol.split(':');
      if (!symbol) continue;
      this.bySymbol.set(symbol.toUpperCase(), tradingSymbol);
      const name = names[tradingSymbol];
      if (name) this.byName.set(normaliseCompanyName(name), tradingSymbol);
    }
  }

  map(exchangeSymbol: string, companyName?: string): string | undefined {
    const symbol = exchangeSymbol.trim().toUpperCase();
    if (symbol) {
      const bySymbol = this.bySymbol.get(symbol);
      if (bySymbol) return bySymbol;
    }
    return companyName
      ? this.byName.get(normaliseCompanyName(companyName))
      : undefined;
  }

  /** How many stocks can be mapped (for the start-up log). */
  get size(): number {
    return this.bySymbol.size;
  }
}
