import type { Bus } from '../bus/bus';
import type { Clock } from '../clock/clock';
import { istDate } from '../clock/ist';
import {
  referenceDataConfig,
  type ReferenceData,
} from '../config/referenceData';
import type { AppLogger } from '../logger/appLogger';

const DAY_MS = 24 * 60 * 60_000;

/** Conservative fallback if exchange history cannot establish the last session. */
function previousWeekday(today: string): string {
  const day = new Date(`${today}T00:00:00Z`);
  do {
    day.setUTCDate(day.getUTCDate() - 1);
  } while (day.getUTCDay() === 0 || day.getUTCDay() === 6);
  return day.toISOString().slice(0, 10);
}

export function checkReferenceData(
  data: ReferenceData,
  watchlist: readonly string[],
  clock: Clock,
  logger: AppLogger,
  bus: Bus,
  previousTradingDay: string | undefined,
): void {
  const now = clock.now();
  const today = istDate(now);
  const warn = (message: string) => {
    logger.warn(message, { correlationId: `reference-data:${today}` });
    bus.emit(
      'system.alert',
      { level: 'warn', message },
      {
        correlationId: `reference-data:${today}`,
      },
    );
  };
  const missing = watchlist.filter((symbol) => !data.sectors[symbol]);
  if (missing.length) {
    warn(`Missing sector for watchlist symbols: ${missing.join(', ')}`);
  }
  if (!previousTradingDay) {
    warn(
      'Previous trading day unavailable; ASM/GSM freshness uses weekdays only',
    );
  }
  const previous = previousTradingDay ?? previousWeekday(today);
  if (data.asmGsm.asOf < previous || data.asmGsm.asOf > today) {
    warn(
      `ASM/GSM reference data asOf ${data.asmGsm.asOf} is stale or future-dated; previous trading day ${previous}`,
    );
  }
  const limit = now.getTime() + referenceDataConfig.eventLookaheadDays * DAY_MS;
  if (
    !data.events.some((event) => {
      const at = Date.parse(event.at);
      return (
        (event.scope === undefined || event.scope === 'ALL') &&
        at >= now.getTime() &&
        at <= limit
      );
    })
  ) {
    warn(
      `No ALL-scope scheduled event in the next ${referenceDataConfig.eventLookaheadDays} days`,
    );
  }
}
