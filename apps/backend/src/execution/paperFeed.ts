import type { Bus } from '../bus/bus';
import type { PaperBroker } from './paperBroker';

/**
 * Drives the PaperBroker from the market feed: every `tick` event fills the
 * orders it reaches. Attach it before the Executor so that fills are in the
 * order book by the time the Executor reacts to the same tick.
 */
export function attachPaperFeed(bus: Bus, broker: PaperBroker): void {
  bus.on('tick', (event) => broker.onTick(event.payload));
}
