import { deepFreeze } from './deepFreeze';

/**
 * Simulator (replay of one stored day). Development tool only: it never
 * touches the broker or writes to the database.
 */
export const simulatorConfig = deepFreeze({
  /** HTTP port of `npm run sim` (bound to 127.0.0.1). */
  port: 3100,
  /** Sim clock start (IST), before the pre-open so the day starts normally. */
  startAt: '09:00',
  /** Sim clock end (IST): after the 15:30 close so square-off and endDay run. */
  endAt: '15:32',
  /**
   * Circuit limits are not stored with ticks; the simulator derives them as
   * previous close +/- this fraction. Without limits risk rejects every signal.
   */
  assumedCircuitBand: 0.2,
  /** Real milliseconds between simulated minutes, per speed setting. 0 = max. */
  speeds: { '1x': 60_000, '10x': 6_000, '60x': 1_000, '600x': 100, max: 0 },
  /** The sim clock moves in steps of at most this much, settling async work between. */
  maxStepMs: 1_000,
  /** Log lines kept in memory for the UI. */
  logBufferLines: 20_000,
  /** Directory of the simulator log files. */
  logDir: 'logs/sim',
  /**
   * Downloaded 1-minute candles (*.json.gz), for days without recorded ticks.
   * `npm run sim:download` writes them.
   */
  candleDir: 'data/sim-candles',
  /** Near-miss list length kept for the report. */
  maxNearMisses: 200,
  /**
   * After each close the app replays the day for the live rules and every
   * configs/*.json and stores the results (config_scorecards). Runs in the
   * background; stopping the app cancels it. `npm run sim:nightly` does the same.
   */
  nightly: { enabled: true },
});

export type SimulatorConfig = typeof simulatorConfig;
export type SimSpeed = keyof SimulatorConfig['speeds'];
