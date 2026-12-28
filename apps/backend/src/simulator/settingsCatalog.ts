import { rules, type RulesConfig } from '../config/rules';
import {
  overridableRules,
  RuleOverrideError,
  type RuleExperiment,
} from './ruleOverrides';

/**
 * Plain-language names and sensible limits of the settings on the simulator
 * screen. Settings that cannot change a replay are left out on purpose:
 * `filters.maxSpreadPct`, `filters.depthMult` (risk.ts decides those),
 * `pullback.zoneAtr` (not read by the rule), `practice.closeMinutes`, and the
 * news thresholds (a replay has no news).
 *
 * ATR is the usual size of a 5-minute candle; R is the amount risked.
 */
interface SettingText {
  label: string;
  help: string;
  max: number;
  min?: number;
  /** Counts of candles and points. */
  whole?: boolean;
}

export interface SettingGroup {
  id: string;
  title: string;
  /** The switch that must be on before these settings do anything. */
  needs?: RuleExperiment;
  note?: string;
  settings: Record<string, SettingText>;
}

const points = (label: string): SettingText => ({
  label,
  help: 'Penalty points.',
  max: 100,
});
const candles = (
  label: string,
  help: string,
  max: number,
  min = 1,
): SettingText => ({ label, help, max, min, whole: true });

export const SETTING_GROUPS: readonly SettingGroup[] = [
  {
    id: 'targets',
    title: 'Targets and reward ratio',
    settings: {
      'targets.t1R': {
        label: 'First target (R)',
        help: '1 = as far as the stop is.',
        min: 0.1,
        max: 10,
      },
      'targets.t1ExitFrac': {
        label: 'Share sold at the first target',
        help: '0.5 = half. The stop then moves to breakeven.',
        max: 1,
      },
      'targets.t2R': {
        label: 'Final target (R)',
        help: '2 = twice the risk. risk.ts rejects trades below 1.5.',
        min: 0.1,
        max: 20,
      },
      'targets.levelOffsetR': {
        label: 'Stop short of the next level by (R)',
        help: 'The final target sits this far before a price level.',
        max: 2,
      },
      'filters.minRoomR': {
        label: 'Least room to the final target (R)',
        help: 'Skips a trade when a level is closer than this.',
        max: 10,
      },
    },
  },
  {
    id: 'stop',
    title: 'Stop loss',
    settings: {
      'stop.bufferAtr': {
        label: 'Gap behind the chart level (ATR)',
        help: 'Bigger = wider stop.',
        max: 5,
      },
      'stop.bufferTicks': {
        label: 'Least gap, in price steps',
        help: 'Used when the ATR gap is smaller.',
        max: 100,
        whole: true,
      },
      'stop.minRiskAtr': {
        label: 'Narrowest stop (ATR)',
        help: 'A closer stop is widened to this.',
        max: 20,
      },
      'stop.maxRiskAtr': {
        label: 'Widest stop (ATR)',
        help: 'A wider stop skips the trade.',
        min: 0.1,
        max: 30,
      },
    },
  },
  {
    id: 'manage',
    title: 'While a trade is open',
    note: 'Practice trades ignore these: only their stop, targets and the 15:15 close end them.',
    settings: {
      'manage.vwapExitAtr': {
        label: 'Exit when past VWAP by (ATR)',
        help: 'Closes a trade that ends a candle on the wrong side of VWAP.',
        max: 20,
      },
      'manage.timeStopCandles': candles(
        'Time stop after (5-minute candles)',
        '12 = one hour without progress.',
        75,
      ),
      'manage.timeStopMinR': {
        label: 'Progress that avoids the time stop (R)',
        help: 'At least this much profit keeps the trade open.',
        max: 5,
      },
      'manage.trailCandles': candles(
        'Trail behind the last (candles)',
        'More = looser trailing stop after the first target.',
        30,
      ),
      'manage.trailEmaAtr': {
        label: 'Trail behind EMA 9 by (ATR)',
        help: 'Bigger = looser.',
        max: 5,
      },
    },
  },
  {
    id: 'orb',
    title: 'Opening range breakout',
    settings: {
      'orb.minVolRatio': {
        label: 'Breakout volume (times usual)',
        help: 'Lower = more trades.',
        max: 20,
      },
      'orb.maxGapPct': {
        label: 'Largest opening gap (%)',
        help: 'Bigger gaps are skipped.',
        max: 20,
      },
      'orb.minOrAtrFrac': {
        label: 'Smallest opening range (of the daily ATR)',
        help: '0.125 = an eighth of a normal day.',
        max: 2,
      },
      'orb.maxOrAtrFrac': {
        label: 'Largest opening range (of the daily ATR)',
        help: '0.3 = 30% of a normal day.',
        max: 5,
      },
      'orb.maxChaseAtr': {
        label: 'Furthest entry past the range (ATR)',
        help: 'Later breakouts are skipped.',
        max: 10,
      },
      'orb.validCandles': candles(
        'Entry order stays open (candles)',
        'Cancelled when not filled by then.',
        20,
      ),
    },
  },
  {
    id: 'breakout',
    title: 'Level breakout',
    settings: {
      'breakout.minVolRatio': {
        label: 'Breakout volume (times usual)',
        help: 'Lower = more trades.',
        max: 20,
      },
      'breakout.closeBeyondAtr': {
        label: 'Close past the level by (ATR)',
        help: 'Bigger = clearer breaks only.',
        max: 5,
      },
      'breakout.minBodyPct': {
        label: 'Candle body (share of its range)',
        help: '0.5 = the body is half the candle.',
        max: 1,
      },
      'breakout.testToleranceAtr': {
        label: 'Counts as an earlier test within (ATR)',
        help: 'How close price must have come before.',
        max: 5,
      },
      'breakout.retestOffsetAtr': {
        label: 'Entry past the level on the retest (ATR)',
        help: 'Bigger = filled more often, at a worse price.',
        max: 5,
      },
      'breakout.retestCandles': candles(
        'Wait for the retest (candles)',
        'Cancelled when price does not come back by then.',
        20,
      ),
      'breakout.stopAtr': {
        label: 'Stop behind the level (ATR)',
        help: 'Bigger = wider stop.',
        max: 10,
      },
    },
  },
  {
    id: 'pullback',
    title: 'VWAP pullback',
    settings: {
      'pullback.trendCandles': candles(
        'Steady trend for (candles)',
        'EMA 9 beyond EMA 20 for this long.',
        40,
      ),
      'pullback.lookback': candles(
        'Look for the pullback in the last (candles)',
        '12 = one hour.',
        60,
        4,
      ),
      'pullback.maxPbVolRatio': {
        label: 'Highest pullback volume (times usual)',
        help: 'A pullback should be quiet.',
        max: 20,
      },
      'pullback.triggerVolRatio': {
        label: 'Trigger candle volume (times usual)',
        help: 'Lower = more trades.',
        max: 20,
      },
      'pullback.maxBelowVwapAtr': {
        label: 'Deepest close past VWAP (ATR)',
        help: 'A deeper pullback is skipped.',
        max: 10,
      },
      'pullback.rsiMin': { label: 'Lowest RSI', help: '0 to 100.', max: 100 },
      'pullback.rsiMax': { label: 'Highest RSI', help: '0 to 100.', max: 100 },
      'pullback.validCandles': candles(
        'Entry order stays open (candles)',
        'Cancelled when not filled by then.',
        20,
      ),
    },
  },
  {
    id: 'filters',
    title: 'Final filters',
    settings: {
      'filters.rsiMax': {
        label: 'Highest RSI for a buy',
        help: 'Above this the move is stretched.',
        max: 100,
      },
      'filters.rsiMinShort': {
        label: 'Lowest RSI for a short',
        help: 'Below this the move is stretched.',
        max: 100,
      },
      'filters.maxVwapDistAtr': {
        label: 'Furthest from VWAP (ATR)',
        help: 'Later entries are skipped.',
        max: 50,
      },
      'filters.spikeAtr': {
        label: 'Largest signal candle (ATR)',
        help: 'A bigger candle is a spike.',
        max: 50,
      },
      'filters.cooldownCandles': candles(
        'Wait after a stop-out (candles)',
        'Per stock. risk.ts also waits 15 minutes.',
        75,
        0,
      ),
    },
  },
  {
    id: 'market',
    title: 'Market and day type',
    settings: {
      'regime.minNiftyMovePct': {
        label: 'Nifty move that counts as a trend (%)',
        help: 'Lower = more trending days, so more setups may run.',
        max: 5,
      },
      'cpr.narrowPct': {
        label: 'CPR width of a trend day, below (%)',
        help: 'From the previous day’s prices.',
        max: 10,
      },
      'cpr.widePct': {
        label: 'CPR width of a range day, above (%)',
        help: 'Range days block opening range breakouts.',
        max: 10,
      },
    },
  },
  {
    id: 'practice',
    title: 'Practice entries',
    needs: 'practice',
    settings: {
      'practice.minGapPct': {
        label: 'Smallest opening gap (%)',
        help: 'For the entry on a gap that keeps going.',
        max: 20,
      },
      'practice.rangeCandles': candles(
        'Opening range length (5-minute candles)',
        '6 = the first 30 minutes.',
        24,
      ),
      'practice.minStopMargin': {
        label: 'Room above the closest stop that covers charges',
        help: '1.03 = 3% wider than the minimum.',
        min: 1,
        max: 5,
      },
      'practice.entryOffsetPct': {
        label: 'Pay up to this far past the close (fraction)',
        help: '0.0005 = 0.05%.',
        max: 0.005,
      },
      'practice.validCandles': candles(
        'Entry order stays open (candles)',
        'Cancelled when not filled by then.',
        20,
      ),
    },
  },
  {
    id: 'scoring',
    title: 'Penalty scoring',
    needs: 'scoring',
    settings: {
      'scoring.skipAt': {
        label: 'Skip the trade from (points)',
        help: 'Higher = more trades.',
        max: 200,
      },
      'scoring.halfSizeFrom': {
        label: 'Reduce the size from (points)',
        help: 'Below this the size is full.',
        max: 200,
      },
      'scoring.borderlineSizeMult': {
        label: 'Reduced size (share of full)',
        help: '0.5 = half.',
        min: 0.05,
        max: 1,
      },
      'scoring.regimePts': points('Nifty is not trending'),
      'scoring.noDirectionPts': points('Stock has no direction'),
      'scoring.vwapEmaPts': points('VWAP and EMAs not aligned'),
      'scoring.trendCap': points('Most points for the trend group'),
      'scoring.volumePts': points('Volume below the rule'),
      'scoring.veryLowVolumePts': points('Volume very low'),
      'scoring.veryLowVolumeFrac': {
        label: 'Very low means below (share of the rule)',
        help: '0.5 = half of what the rule asks.',
        max: 1,
      },
      'scoring.pullbackVolumePts': points('Pullback volume high'),
      'scoring.volumeCap': points('Most points for the volume group'),
      'scoring.extendedPts': points('Price stretched'),
      'scoring.extendedCap': points('Most points for stretched price'),
      'scoring.dayTypePts': points('CPR says range day'),
      'scoring.weakCandlePts': points('Weak breakout candle'),
    },
  },
  {
    id: 'dayRank',
    title: 'Best stocks of the moment',
    needs: 'dayRank',
    settings: {
      'dayRank.top': candles(
        'Stocks that may trade',
        'The best-ranked watched stocks. Re-ranked during the day.',
        200,
      ),
      'dayRank.everyMinutes': {
        label: 'Rank again every (minutes)',
        help: 'In steps of 5, one candle.',
        min: 5,
        max: 360,
        whole: true,
      },
      'dayRank.volumeWeight': {
        label: 'Weight of volume above normal',
        help: 'Normal or low volume is never a penalty by itself.',
        max: 1,
      },
      'dayRank.dailyMoveWeight': {
        label: 'Weight of the usual daily move',
        help: 'Lets steady stocks with a good daily move rank high.',
        max: 1,
      },
    },
  },
  {
    id: 'room',
    title: 'Room to move',
    needs: 'roomCheck',
    settings: {
      'room.minStopMultiple': {
        label: 'Least room (times the stop)',
        help: 'The room must also fit the smallest target risk.ts allows.',
        max: 10,
      },
      'room.levelReachedPct': {
        label: 'Ignore levels closer than (%)',
        help: 'Such a level counts as already reached.',
        max: 2,
      },
    },
  },
  {
    id: 'biggerMoves',
    title: 'Bigger moves: 15-minute setups, target at R1 to R3',
    needs: 'biggerMoves',
    settings: {
      'biggerMoves.minTargetR': {
        label: 'Smallest target (times the stop)',
        help: 'Bigger = fewer trades with further targets. Under 1.5 the risk checks refuse the trade.',
        min: 1.5,
        max: 6,
      },
      'biggerMoves.entryValidCandles': {
        label: 'Entry order valid for (5-minute candles)',
        help: 'An order that has not filled by then is cancelled.',
        min: 1,
        max: 12,
        whole: true,
      },
      'biggerMoves.bufferPct': {
        label: 'Gap beyond the swing (%)',
        help: 'Bigger = wider stop.',
        max: 1,
      },
      'biggerMoves.minStopMargin': {
        label: 'Closest stop (times what the charges need)',
        help: 'A closer stop is moved out to this.',
        min: 1,
        max: 2,
      },
    },
  },
  {
    id: 'costFilter',
    title: 'Cost filter',
    needs: 'costFilter',
    settings: {
      'costFilter.minMultiple': {
        label: 'Smallest target (times the full cost)',
        help: 'Cost = brokerage, STT, GST, other charges and slippage. Bigger = fewer trades.',
        max: 20,
      },
      'costFilter.slippagePct': {
        label: 'Expected slippage, both ways (%)',
        help: 'Counted as a cost next to the charges.',
        max: 2,
      },
    },
  },
  {
    id: 'atrPlan',
    title: 'Stop and target from the ATR',
    needs: 'atrPlan',
    settings: {
      'atrPlan.stopAtr5': {
        label: 'Stop (times the 5-minute ATR)',
        help: 'The larger of the two stops counts, and never less than the charges need.',
        max: 10,
      },
      'atrPlan.stopAtr15': {
        label: 'Stop (times the 15-minute ATR)',
        help: 'Bigger = wider stop, smaller chance of being stopped by noise.',
        max: 10,
      },
      'atrPlan.targetAtr15': {
        label: 'Target (times the 15-minute ATR)',
        help: 'Bigger = further target, reached less often.',
        max: 20,
      },
      'atrPlan.minTargetR': {
        label: 'Smallest target (times the stop)',
        help: 'Under 1.5 the risk checks refuse the trade.',
        min: 1.5,
        max: 6,
      },
      'atrPlan.minStopMargin': {
        label: 'Closest stop (times what the charges need)',
        help: 'A closer stop is moved out to this.',
        min: 1,
        max: 2,
      },
    },
  },
  {
    id: 'dailyMovers',
    title: 'Only stocks that move every day',
    needs: 'dailyMovers',
    settings: {
      'dailyMovers.days': {
        label: 'Days looked at',
        help: 'Trading days before today.',
        min: 1,
        max: 20,
        whole: true,
      },
      'dailyMovers.minDays': {
        label: 'Good days needed',
        help: 'Range and turnover must both be good on the same day.',
        max: 20,
        whole: true,
      },
      'dailyMovers.minRangePct': {
        label: 'Good daily range (%)',
        help: 'High minus low, in percent of the close.',
        max: 20,
      },
      'dailyMovers.minTurnoverCrore': {
        label: 'Good daily turnover (₹ crore)',
        help: 'Price times volume.',
        max: 10_000,
      },
    },
  },
  {
    id: 'morningPlan',
    title: 'Morning plan: 10 stocks ready, first few to break',
    needs: 'morningPlan',
    settings: {
      'morningPlan.stocks': {
        label: 'Stocks prepared',
        help: 'The best of the pool, ranked by the scanner.',
        min: 1,
        max: 40,
        whole: true,
      },
      'morningPlan.maxTrades': {
        label: 'Trades taken per day',
        help: 'The first to break. risk.ts may allow fewer at the same time.',
        min: 1,
        max: 20,
        whole: true,
      },
      'morningPlan.rangeMinutes': {
        label: 'No entry in the first (minutes)',
        help: 'In steps of 5. The level must also clear the range of these minutes.',
        min: 15,
        max: 60,
        whole: true,
      },
      'morningPlan.stopAtrDaily': {
        label: 'Stop (share of the usual daily move)',
        help: 'Never closer than the charges need.',
        max: 1,
      },
      'morningPlan.targetAtrDaily': {
        label: 'Target (share of the usual daily move)',
        help: 'Under 1.5 times the stop the stock is not planned.',
        max: 2,
      },
      'morningPlan.minStopMargin': {
        label: 'Closest stop (times what the charges need)',
        help: 'A closer stop is moved out to this.',
        min: 1,
        max: 2,
      },
      'morningPlan.minVolRatio': {
        label: 'Volume of the break (times usual for that time)',
        help: 'Bigger = fewer, stronger breaks.',
        max: 10,
      },
      'morningPlan.maxChaseR': {
        label: 'Furthest past the level (times the stop)',
        help: 'Smaller = no chasing.',
        max: 3,
      },
      'morningPlan.entryOffsetPct': {
        label: 'Limit price past the close (fraction)',
        help: '0.0005 = 0.05%.',
        max: 0.01,
      },
    },
  },
  {
    id: 'planRank',
    title: 'Morning table: best 3 picked, the rest in reserve',
    needs: 'planByProfit',
    settings: {
      'planRank.budget': {
        label: 'Money shared by the picks (₹)',
        help: 'Split equally. risk.ts still caps every order.',
        min: 1_000,
        max: 10_000_000,
      },
      'planRank.minProfit': {
        label: 'Least planned profit (₹)',
        help: 'After charges and slippage, at the target. Below this the stock is rejected.',
        max: 100_000,
      },
      'planRank.slippagePct': {
        label: 'Expected slippage, both ways together (%)',
        help: 'In percent of the trade value.',
        max: 2,
      },
      'planRank.priorBreaks': {
        label: 'Caution with few past breaks',
        help: 'Bigger = a stock needs more past breaks to stand out from the list.',
        max: 500,
        whole: true,
      },
    },
  },
  {
    id: 'nextLevel',
    title: 'Next level: follow the price from R1 to R2',
    needs: 'nextLevel',
    settings: {
      'nextLevel.minVolRatio': {
        label: 'Volume needed to count as a break (times usual)',
        help: 'Bigger = fewer breaks count.',
        max: 10,
      },
      'nextLevel.stopBehindPct': {
        label: 'Stop behind a broken level (%)',
        help: 'Bigger = more room for the price to come back.',
        max: 5,
      },
      'nextLevel.lockPct': {
        label: 'Stop behind a reached target (%)',
        help: 'Protects the profit until the candle closes.',
        max: 5,
      },
      'nextLevel.beforeLevelPct': {
        label: 'New target before the next level (%)',
        help: 'Bigger = takes the profit earlier.',
        max: 1,
      },
      'nextLevel.minNextPct': {
        label: 'Closest next target (%)',
        help: 'Closer levels are passed over.',
        max: 5,
      },
    },
  },
  {
    id: 'volumeExit',
    title: 'Volume exit',
    needs: 'volumeExit',
    settings: {
      'volumeExit.minVolRatio': {
        label: 'Volume against the trade (times usual)',
        help: 'Bigger = exits less often.',
        max: 10,
      },
      'volumeExit.minBodyPct': {
        label: 'Smallest candle body (share of its range)',
        help: '0.5 = at least half of the candle.',
        max: 1,
      },
    },
  },
  {
    id: 'plannedProfit',
    title: 'Smallest planned profit',
    needs: 'minProfit',
    settings: {
      'plannedProfit.minRupees': {
        label: 'Least planned profit (₹)',
        help: 'After charges and slippage, at the real order size.',
        max: 10_000,
      },
      'plannedProfit.slippagePct': {
        label: 'Expected slippage, both ways (%)',
        help: '0.15 = ₹75 on a ₹50,000 trade.',
        max: 2,
      },
    },
  },
];

/** The groups with today's rule values, for the screen. */
export function settingsForScreen(base: RulesConfig = rules) {
  const live = new Map(overridableRules(base).map((r) => [r.key, r.value]));
  return SETTING_GROUPS.map(({ settings, ...group }) => ({
    ...group,
    settings: Object.entries(settings).map(([key, s]) => {
      const value = live.get(key);
      if (value === undefined) throw new Error(`Unknown setting ${key}`);
      return {
        key,
        value,
        label: s.label,
        help: s.help,
        min: s.min ?? 0,
        max: s.max,
        whole: s.whole ?? false,
      };
    }),
  }));
}

/** Rejects settings that are not on the screen or outside their limits. */
export function checkSettings(overrides: Readonly<Record<string, unknown>>) {
  const known = new Map(
    SETTING_GROUPS.flatMap((g) => Object.entries(g.settings)),
  );
  for (const [key, value] of Object.entries(overrides)) {
    const setting = known.get(key);
    if (!setting) throw new RuleOverrideError(`${key} is not a setting`);
    const min = setting.min ?? 0;
    if (
      typeof value !== 'number' ||
      !(value >= min && value <= setting.max) ||
      (setting.whole && !Number.isInteger(value))
    ) {
      throw new RuleOverrideError(
        `${setting.label} must be ${
          setting.whole ? 'a whole number' : 'a number'
        } from ${min} to ${setting.max}`,
      );
    }
  }
}
