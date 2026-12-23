import { rules, type RulesConfig } from '../config/rules';
import { slotOf } from '../indicators/volumeProfile';
import type { IndicatorSnapshot } from '../types/indicators';

const MINUTES: Record<string, number> = { '5m': 5, '15m': 15 };

export interface VolumeReading {
  /** The ratio the rules compare with their threshold. */
  value: number;
  /** Which ratio `value` is ('TIME_OF_DAY' only when the slot has enough sessions). */
  basis: 'ROLLING_20' | 'TIME_OF_DAY';
  /** Both ratios in words, for the rule detail. */
  detail: string;
}

const f = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : 'n/a');

/**
 * The volume ratio a rule should use, per `rules.volume.basis`. The other
 * ratio is reported next to it, so every check records both measures.
 */
export function volumeRatio(
  s: Pick<
    IndicatorSnapshot,
    'ts' | 'timeframe' | 'volRatio' | 'volRatioTod' | 'volTodSessions'
  >,
  config: RulesConfig = rules,
): VolumeReading {
  const slot = slotOf(
    new Date(s.ts.getTime() - (MINUTES[s.timeframe] ?? 5) * 60_000),
  );
  const sessions = s.volTodSessions ?? 0;
  const tod = s.volRatioTod ?? Number.NaN;
  const usable =
    Number.isFinite(tod) && sessions >= config.volume.minProfileSessions;
  const rolling = `${f(s.volRatio)}x last 20 candles`;
  const usual = usable
    ? `${f(tod)}x usual for ${slot} (${sessions} sessions)`
    : `usual for ${slot} n/a (${sessions} sessions)`;
  if (config.volume.basis === 'TIME_OF_DAY' && usable) {
    return { value: tod, basis: 'TIME_OF_DAY', detail: `${usual}; ${rolling}` };
  }
  return {
    value: s.volRatio,
    basis: 'ROLLING_20',
    detail:
      config.volume.basis === 'TIME_OF_DAY'
        ? `${rolling} (fallback: ${usual})`
        : `${rolling}; ${usual}`,
  };
}
