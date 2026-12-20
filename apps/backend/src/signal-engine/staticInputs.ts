import { instrumentConfig, type InstrumentConfig } from '../config/instruments';
import type { EventCalendar, NewsScoreProvider, SectorProvider } from './ports';

/** Sectors from `config/instruments.ts`. */
export class ConfigSectors implements SectorProvider {
  constructor(private readonly config: InstrumentConfig = instrumentConfig) {}

  sectorOf(symbol: string): string | undefined {
    return this.config.sectors[symbol];
  }
}

/** Scheduled events from `config/instruments.ts`. */
export class ConfigEventCalendar implements EventCalendar {
  constructor(private readonly config: InstrumentConfig = instrumentConfig) {}

  eventWithin(now: Date, minutes: number) {
    const limit = now.getTime() + minutes * 60_000;
    return this.config.events.find((event) => {
      const at = Date.parse(event.at);
      return at >= now.getTime() && at <= limit;
    });
  }
}

/** Neutral news until the News module is connected (milestone M6). */
export class NeutralNews implements NewsScoreProvider {
  effectiveScore(): number {
    return 0;
  }
}
