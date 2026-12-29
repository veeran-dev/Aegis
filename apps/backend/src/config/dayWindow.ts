import { deepFreeze } from './deepFreeze';

/** When a trading day may start, and when `npm run day` closes the app. */
export const dayWindow = deepFreeze({
  /**
   * A feed that reconnects during the night does not start the new day: the
   * circuit limits and the ASM/GSM list would still be yesterday's.
   */
  startFrom: '07:00',
  /**
   * With EXIT_AFTER_CLOSE=on the app closes once the day is saved, and at this
   * time at the latest. A replay comparison that is still running is dropped;
   * `npm run sim:nightly` does it later.
   */
  exitLatest: '17:30',
  /** How often the app checks whether it can close. */
  checkEveryMs: 15_000,
  /** A shutdown that hangs longer than this is ended by force. */
  shutdownLimitMs: 180_000,
});
