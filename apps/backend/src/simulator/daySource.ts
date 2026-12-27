import type { Pool } from 'pg';
import type { SimulatorConfig } from '../config/simulator';
import type { SimDayData } from './dayData';
import { listSimDays, loadSimDay, type SimDayOption } from './dbDayLoader';

/** Where simulated days come from: recorded ticks or downloaded candles. */
export interface DaySource {
  list(): Promise<SimDayOption[]>;
  load(date: string, stocks: readonly string[]): Promise<SimDayData>;
  /** Clock step suited to how dense the ticks are; default the live-like one. */
  config?: SimulatorConfig;
}

export const recordedDays = (pool: Pool): DaySource => ({
  list: () => listSimDays(pool),
  load: (date, stocks) => loadSimDay(pool, date, stocks),
});
