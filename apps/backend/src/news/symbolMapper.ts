/** Maps an exchange symbol to the trading symbol; only watched stocks map. */
export class SymbolMapper {
  private readonly bySymbol = new Map<string, string>();

  constructor(watchlist: readonly string[]) {
    for (const tradingSymbol of watchlist) {
      const [, symbol] = tradingSymbol.split(':');
      if (symbol) this.bySymbol.set(symbol.toUpperCase(), tradingSymbol);
    }
  }

  map(exchangeSymbol: string): string | undefined {
    return this.bySymbol.get(exchangeSymbol.trim().toUpperCase());
  }
}
