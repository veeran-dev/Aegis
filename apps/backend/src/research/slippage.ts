export interface DepthLevel {
  price: number;
  quantity: number;
}

export interface Book {
  buy: readonly DepthLevel[];
  sell: readonly DepthLevel[];
}

/** Average price for `value` rupees taken from the best level onwards. */
function averagePrice(
  levels: readonly DepthLevel[],
  value: number,
): number | undefined {
  let left = value;
  let shares = 0;
  for (const { price, quantity } of levels) {
    if (!(price > 0) || !(quantity > 0)) continue;
    const take = Math.min(left, price * quantity);
    shares += take / price;
    left -= take;
    if (left <= 1e-6) return value / shares;
  }
  return undefined;
}

/**
 * Cost of buying and selling `value` rupees at once, in percent of the mid
 * price: the spread plus walking the book. Undefined when the book is empty,
 * crossed, or its visible levels are too thin.
 */
export function roundTripPct(book: Book, value: number): number | undefined {
  const ask = averagePrice(book.sell, value);
  const bid = averagePrice(book.buy, value);
  const bestAsk = book.sell[0]?.price;
  const bestBid = book.buy[0]?.price;
  if (ask === undefined || bid === undefined) return undefined;
  if (!(bestAsk > bestBid)) return undefined;
  return ((ask - bid) / ((bestAsk + bestBid) / 2)) * 100;
}

/** The value below which `q` (0-1) of the sorted sample lies. */
export function quantile(values: readonly number[], q: number): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}

export interface SlippageSample {
  symbol: string;
  /** Undefined when the visible book could not fill the trade. */
  pct: number | undefined;
}

export function formatSlippage(
  samples: readonly SlippageSample[],
  assumedPct: number,
): string {
  const bySymbol = new Map<string, Array<number | undefined>>();
  for (const { symbol, pct } of samples) {
    const list = bySymbol.get(symbol);
    if (list) list.push(pct);
    else bySymbol.set(symbol, [pct]);
  }
  const filled = (list: ReadonlyArray<number | undefined>) =>
    list.filter((v): v is number => v !== undefined);
  const show = (value: number) =>
    Number.isNaN(value) ? '    n/a' : `${value.toFixed(3)}%`;
  const row = (label: string, list: ReadonlyArray<number | undefined>) => {
    const ok = filled(list);
    return `  ${label.padEnd(20)} ${String(list.length).padStart(
      7,
    )} minutes  typical ${show(quantile(ok, 0.5))}  worst tenth ${show(
      quantile(ok, 0.9),
    )}  too thin ${((100 * (list.length - ok.length)) / list.length).toFixed(
      0,
    )}%`;
  };
  const rows = [...bySymbol]
    .map(([symbol, list]) => ({
      symbol,
      list,
      typical: quantile(filled(list), 0.5),
    }))
    .sort(
      (a, b) =>
        (Number.isNaN(b.typical) ? Infinity : b.typical) -
        (Number.isNaN(a.typical) ? Infinity : a.typical),
    );
  return [
    'Round-trip slippage from recorded bid and ask prices',
    ...rows.map((r) => row(r.symbol, r.list)),
    row(
      'All stocks',
      samples.map((s) => s.pct),
    ),
    `  Test 1 assumes ${assumedPct}%.`,
  ].join('\n');
}
