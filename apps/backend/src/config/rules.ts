import { deepFreeze } from './deepFreeze';

/** Rule set v1 (README-rules.md section 14). Every signal stores `version`. */
export const rules = deepFreeze({
  version: 'v1',
  time: {
    orbStart: '09:30',
    orbEnd: '10:30',
    entryStart: '09:45',
    lunch: ['12:00', '13:00'],
    cutoff: '14:45',
    squareOff: '15:15',
    /** Level breakout and pullback setups stop at 14:30 (rules sections 6.2, 6.3). */
    setupEnd: '14:30',
  },
  regime: {
    minNiftyMovePct: 0.25,
    shockPct15m: 1.5,
    sidewaysSizeMult: 0.5,
    /**
     * Setups allowed while Nifty is SIDEWAYS (always at sidewaysSizeMult):
     * 'PULLBACK_ONLY' (live) or 'ALL' (experiment sidewaysAllSetups: breakouts
     * and ORB too, for stocks moving on their own while the index is flat).
     */
    sidewaysSetups: 'PULLBACK_ONLY' as 'PULLBACK_ONLY' | 'ALL',
    /** Observe-only ADX and volatility diagnostics; these do not gate trades. */
    adxTrendMin: 25,
    emaSlopeLookback15m: 3,
    volatilityLookback15m: 20,
    lowVolatilityRatio: 0.75,
    highVolatilityRatio: 1.5,
    /** Pause after a Nifty shock candle (rules G8). */
    shockPauseMinutes: 15,
    /** |news score| at or above this lets a stock trade against the regime (R1-X). */
    newsExceptionScore: 0.5,
    newsExceptionSizeMult: 0.5,
  },
  cpr: { narrowPct: 0.25, widePct: 0.75 },
  orb: {
    /**
     * When the CPR day-type gate (A_DAYTYPE) lets ORB run:
     * - CPR: only on days not marked RANGE_LIKELY by CPR width.
     * - CPR_OR_TREND: also when Nifty's regime is a trend in the trade's
     *   direction (experiment: CPR called 2026-12-22 a range day while Nifty
     *   trended down all session).
     * - OFF: no day-type gate (experiment orbLite).
     */
    dayTypeGate: 'CPR' as 'CPR' | 'CPR_OR_TREND' | 'OFF',
    /**
     * Whether ORB needs the stock's own direction (bias) to match (A1). false
     * (experiment orbLite): a stock without a direction may still trade the
     * side its price breaks out of the opening range, if the Nifty regime
     * allows that side; a stock pointing the other way is still skipped.
     */
    requireBias: true as boolean,
    maxGapPct: 2,
    minOrAtrFrac: 0.125,
    maxOrAtrFrac: 0.3,
    maxChaseAtr: 0.5,
    minVolRatio: 1.5,
    /** Entry order stays valid for this many candles. */
    validCandles: 2,
  },
  breakout: {
    closeBeyondAtr: 0.1,
    minVolRatio: 1.8,
    minBodyPct: 0.5,
    mode: 'RETEST',
    retestCandles: 3,
    stopAtr: 0.5,
    /** Entry offset beyond the level in RETEST mode, in ATR5. */
    retestOffsetAtr: 0.1,
    /** A level counts as "tested" when a candle came this close, in ATR5. */
    testToleranceAtr: 0.1,
    /** Validity of the BREAK-mode buy-stop, in candles. */
    breakValidCandles: 2,
  },
  pullback: {
    trendCandles: 6,
    lookback: 12,
    zoneAtr: 0.2,
    maxPbVolRatio: 1.0,
    maxBelowVwapAtr: 0.3,
    triggerVolRatio: 1.2,
    rsiMin: 40,
    rsiMax: 65,
    validCandles: 1,
  },
  filters: {
    rsiMax: 72,
    rsiMinShort: 28,
    minRoomR: 1.5,
    maxVwapDistAtr: 2,
    newsBlock: 0.3,
    maxSpreadPct: 0.1,
    depthMult: 3,
    cooldownCandles: 2,
    spikeAtr: 2.5,
  },
  stop: { bufferAtr: 0.1, bufferTicks: 2, minRiskAtr: 0.5, maxRiskAtr: 1.5 },
  targets: { t1R: 1, t1ExitFrac: 0.5, t2R: 2, levelOffsetR: 0.1 },
  manage: {
    vwapExitAtr: 0.2,
    timeStopCandles: 12,
    timeStopMinR: 0.5,
    trailCandles: 2,
    trailEmaAtr: 0.2,
    newsExitScore: 0.5,
  },
  engine: {
    /** Wait this long for every symbol's candle before ranking signals. */
    batchWindowMs: 2000,
  },
  atr: { period: 14 },
  adx: { period: 14 },
  ema: { fast: 9, slow: 20 },
  rsi: { period: 14 },
  volume: {
    smaPeriod: 20,
    /**
     * Which volume ratio the volume rules (A4, B5, C4, C6) use:
     * - 'ROLLING_20': candle volume / average of the previous 20 candles. Reads
     *   low all morning, because volume falls from the open until ~13:00.
     * - 'TIME_OF_DAY' (experiment volByTimeOfDay): candle volume / the median
     *   volume of the same slot (e.g. 11:40) over the previous sessions.
     * Both are always computed and shown in each rule's detail.
     */
    basis: 'ROLLING_20' as 'ROLLING_20' | 'TIME_OF_DAY',
    /** Sessions a slot needs for the time-of-day ratio; fewer falls back to rolling. */
    minProfileSessions: 5,
  },
  /**
   * Practice mode (docs/rules.md): two simple entries that trade on most days,
   * so there are paper trades to learn from. Not profitable in past data. Off
   * here; PRACTICE_MODE=on switches it on in paper, and it can never run live.
   */
  practice: {
    enabled: false as boolean,
    /** A gap entry needs an open this far from the previous close. */
    minGapPct: 1,
    gapCheckAt: '09:45',
    /** The first 30 minutes, in 5m candles. */
    rangeCandles: 6,
    /** Only every 15-minute close can break the range. */
    closeMinutes: 15,
    /** Last 15-minute close that may break the range. */
    orbUntil: '12:00',
    /** How far past the close the limit order may pay (a fraction). */
    entryOffsetPct: 0.0005,
    /** Room above the closest stop that still covers the charges. */
    minStopMargin: 1.03,
    validCandles: 1,
  },
  /**
   * Penalty scoring: confirmations cost points instead of blocking the trade.
   * - 'OFF': not computed.
   * - 'SHADOW' (live): computed and stored next to each check (SCORE_SHADOW);
   *   decides nothing.
   * - 'ON' (experiment scoring): decides the confirmations. Gates, a setup's
   *   defining event, stops, room, news, sector, cooldown and all of risk.ts
   *   stay pass/fail.
   * The points and limits are starting guesses, not tuned values.
   */
  scoring: {
    mode: 'SHADOW' as 'OFF' | 'SHADOW' | 'ON',
    /** Total points at or above this skip the trade. */
    skipAt: 40,
    /** From this total on (below skipAt) a trade is borderline: reduced size. */
    halfSizeFrom: 20,
    borderlineSizeMult: 0.5,
    /** Trend group: one weak trend shows up in all of these, so it is capped. */
    regimePts: 15,
    noDirectionPts: 15,
    vwapEmaPts: 10,
    trendCap: 25,
    /** Volume group. "Very low" is below this fraction of what the rule asks. */
    volumePts: 15,
    veryLowVolumePts: 25,
    veryLowVolumeFrac: 0.5,
    pullbackVolumePts: 10,
    volumeCap: 25,
    /** Extended group: RSI, distance from VWAP, distance past the range. */
    extendedPts: 10,
    extendedCap: 20,
    dayTypePts: 10,
    weakCandlePts: 10,
  },
});

export type RulesConfig = typeof rules;
