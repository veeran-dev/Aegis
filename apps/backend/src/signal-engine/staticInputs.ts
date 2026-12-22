import { getReferenceData, type ReferenceData } from '../config/referenceData';
import type { EventCalendar, NewsScoreProvider, SectorProvider } from './ports';

/** Sectors from the validated reference snapshot. */
export class ConfigSectors implements SectorProvider {
  constructor(
    private readonly config: Pick<
      ReferenceData,
      'sectors'
    > = getReferenceData(),
  ) {}

  sectorOf(symbol: string): string | undefined {
    return this.config.sectors[symbol];
  }
}

/**
 * Sectors for the day: the universe file's industries (set each morning) with
 * data-ref/sectors.json on top. The scanner's per-sector cap and the engine's
 * same-sector filter (F6) then use the same names for every pick.
 */
export class DaySectors implements SectorProvider {
  private day: Readonly<Record<string, string>> = {};

  constructor(private readonly overrides: Readonly<Record<string, string>>) {}

  /** Replaces the day's universe sectors (overrides still win). */
  setUniverse(sectors: Readonly<Record<string, string>>): void {
    this.day = { ...sectors };
  }

  sectorOf(symbol: string): string | undefined {
    return this.overrides[symbol] ?? this.day[symbol];
  }
}

/** Scheduled events from the validated reference snapshot. */
export class ConfigEventCalendar implements EventCalendar {
  constructor(
    private readonly config: Pick<ReferenceData, 'events'> = getReferenceData(),
  ) {}

  eventWithin(now: Date, minutes: number, symbol: string) {
    const limit = now.getTime() + minutes * 60_000;
    return this.config.events.find((event) => {
      const at = Date.parse(event.at);
      return (
        (event.scope === undefined ||
          event.scope === 'ALL' ||
          event.scope === symbol) &&
        at >= now.getTime() &&
        at <= limit
      );
    });
  }
}

/** Neutral news until the News module is connected (milestone M6). */
export class NeutralNews implements NewsScoreProvider {
  effectiveScore(): number {
    return 0;
  }
}
