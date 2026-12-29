import {
  toNormalizedTick,
  type KiteTickEvent,
} from '../market-data/kiteTickerAdapter';
import { TickCleaner } from '../market-data/tickCleaner';
import type { PickDesk } from './desk';

type FeedEvent =
  | KiteTickEvent
  | { type: 'status'; status: string }
  | { type: 'freshness' };

/** Passes the collector's events on to the desk, cleaned like the pipeline's. */
export class PickTicks {
  private readonly cleaner = new TickCleaner();

  constructor(private readonly desk: PickDesk) {}

  handle(event: FeedEvent): void {
    if (event.type === 'status') {
      this.desk.onConnection(event.status === 'connected');
    } else if (event.type === 'tick') {
      const tick = toNormalizedTick(event);
      const cleaned = tick && this.cleaner.clean(tick);
      if (cleaned?.ok) this.desk.onTick(cleaned.tick);
    }
  }
}
