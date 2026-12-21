import type { Bus } from '../bus/bus';
import { getReferenceData } from '../config/referenceData';
import type { RestrictedConfig } from '../config/restricted';
import type { Quote, QuoteProvider, RestrictedList } from './ports';

/**
 * Latest quote per symbol, built from `tick` events. Circuit limits are not
 * part of the tick stream: they are loaded separately (Kite quote API) via
 * `setCircuits`; until then the circuit check fails closed.
 */
export class TickQuoteCache implements QuoteProvider {
  private readonly quotes = new Map<string, Quote>();

  attach(bus: Bus): void {
    bus.on('tick', (event) => {
      const tick = event.payload;
      const previous = this.quotes.get(tick.symbol);
      this.quotes.set(tick.symbol, {
        ...(previous?.upperCircuit !== undefined
          ? { upperCircuit: previous.upperCircuit }
          : {}),
        ...(previous?.lowerCircuit !== undefined
          ? { lowerCircuit: previous.lowerCircuit }
          : {}),
        ltp: tick.price,
        ...(tick.bestBid !== undefined ? { bestBid: tick.bestBid } : {}),
        ...(tick.bestAsk !== undefined ? { bestAsk: tick.bestAsk } : {}),
        ...(tick.depthBuyQty !== undefined
          ? { depthBuyQty: tick.depthBuyQty }
          : {}),
        ...(tick.depthSellQty !== undefined
          ? { depthSellQty: tick.depthSellQty }
          : {}),
      });
    });
  }

  setCircuits(symbol: string, upper: number, lower: number): void {
    const current = this.quotes.get(symbol);
    this.quotes.set(symbol, {
      ltp: current?.ltp ?? Number.NaN,
      ...current,
      upperCircuit: upper,
      lowerCircuit: lower,
    });
  }

  quote(symbol: string): Quote | undefined {
    const quote = this.quotes.get(symbol);
    return quote && Number.isFinite(quote.ltp) ? quote : undefined;
  }
}

/** ASM/GSM membership from the validated reference snapshot. */
export class ConfigRestrictedList implements RestrictedList {
  constructor(
    private readonly config: RestrictedConfig = {
      asmGsm: getReferenceData().asmGsm.symbols,
    },
  ) {}

  isRestricted(symbol: string): boolean {
    return this.config.asmGsm.includes(symbol);
  }
}
