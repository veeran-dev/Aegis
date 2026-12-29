import type { Clock } from '../clock/clock';
import { formatIst, istDate, istMinutesOfDay, parseHhmm } from '../clock/ist';
import { picksConfig } from '../config/picks';
import { describeError } from '../shared/describeError';
import type { MissingPart } from './service';

export interface MorningDeps {
  clock: Clock;
  /** When the saved list for that session was made; undefined without one. */
  savedAt: (tradeDate: string) => Promise<Date | undefined>;
  /** `onlyComplete`: do not save a list that lacks news or the AI. */
  make: (onlyComplete: boolean) => Promise<{
    tradeDate: string;
    saved: boolean;
    missing: readonly MissingPart[];
  }>;
  config?: typeof picksConfig.morning;
}

/** "29 Dec 18:40" style, but plain: 2026-12-29 18:40. */
const when = (date: Date) => formatIst(date).slice(0, 16).replace('T', ' ');

/**
 * `npm run day`: a new list for today, so that filings of the night count. A
 * list saved earlier stays when the new one fails, lacks news or the AI, or
 * takes too long. Returns the line that says which list today uses.
 */
export async function refreshForToday(deps: MorningDeps): Promise<string> {
  const { clock } = deps;
  const cfg = deps.config ?? picksConfig.morning;
  const today = istDate(clock.now());
  const before = await deps.savedAt(today);
  const keep = (why: string) =>
    before
      ? `${why} Today uses the list made ${when(before)}.`
      : `${why} There is no list for today, so no daily pick is traded.`;

  if (istMinutesOfDay(clock.now()) >= parseHhmm(cfg.notAfter)) {
    return keep(`No new list after ${cfg.notAfter}.`);
  }
  if (
    before &&
    istDate(before) === today &&
    clock.now().getTime() - before.getTime() < cfg.reuseMinutes * 60_000
  ) {
    return keep('The list is fresh.');
  }

  let cancel = (): void => undefined;
  const late = new Promise<undefined>((resolve) => {
    cancel = clock.after(cfg.limitMs, () => resolve(undefined));
  });
  try {
    const made = await Promise.race([deps.make(before !== undefined), late]);
    if (!made) {
      return keep(
        `NOT REFRESHED: no new list within ${cfg.limitMs / 60_000} minutes.`,
      );
    }
    if (made.saved && made.tradeDate === today) {
      return made.missing.length
        ? `New list for today saved, but without ${made.missing.join(' and ')}.`
        : 'New list for today saved, with the filings of the night.';
    }
    if (made.missing.length) {
      return keep(
        `NOT REFRESHED: the new list lacks ${made.missing.join(' and ')}.`,
      );
    }
    return keep(`NOT REFRESHED: the new list is for ${made.tradeDate}.`);
  } catch (error) {
    return keep(`NOT REFRESHED: ${describeError(error)}.`);
  } finally {
    cancel();
  }
}
