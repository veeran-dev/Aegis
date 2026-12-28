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
  /**
   * Re-ranking of the watched stocks during the day (DAY_RANK). Off: every
   * watched stock may trade. On (experiment dayRank): only the `top` stocks
   * may open new trades. High volume raises a rank but is never required.
   */
  dayRank: {
    enabled: false as boolean,
    /** How many watched stocks may open new trades. */
    top: 10,
    /** First ranking, and minutes between rankings. */
    from: '09:45',
    everyMinutes: 30,
    /** Weights of the two rank positions. */
    volumeWeight: 0.5,
    dailyMoveWeight: 0.5,
  },
  /**
   * Room check (ROOM). Off: not checked. On (experiment roomCheck): the
   * distance to the next real price level, or what is left of the usual daily
   * move if that is less, must fit the smallest target the risk limits allow
   * and `minStopMultiple` times the stop.
   */
  room: {
    enabled: false as boolean,
    minStopMultiple: 1.5,
    /** A level closer than this (percent) counts as already reached. */
    levelReachedPct: 0.1,
  },
  /**
   * Planned-profit check (MIN_PROFIT). Off: not checked. On (experiment
   * minProfit): skip a trade planned to make less than `minRupees` after
   * charges and slippage, at the size the risk limits allow, counting the half
   * sold at T1 and no profit beyond the room.
   */
  plannedProfit: {
    enabled: false as boolean,
    minRupees: 200,
    /** Expected slippage of the round trip, in percent of the trade value. */
    slippagePct: 0.15,
  },
  /**
   * Cost filter (COST_MULTIPLE). Off: not checked. On (experiment costFilter):
   * the full round-trip cost (brokerage, STT, exchange and SEBI fees, stamp
   * duty, GST and slippage) is worked out before the trade, and the gain at
   * the final target must be at least `minMultiple` times that cost.
   */
  costFilter: {
    enabled: false as boolean,
    minMultiple: 3,
    /** Expected slippage of the round trip, in percent of the trade value. */
    slippagePct: 0.15,
  },
  stop: { bufferAtr: 0.1, bufferTicks: 2, minRiskAtr: 0.5, maxRiskAtr: 1.5 },
  /**
   * Trades built for bigger moves (BIG_ENTRY, BIG_STOP, BIG_TARGET, BIG_COST).
   * Off: setups run on 5m candles with `stop` and `targets`, whose 1.5 x ATR5
   * cap is usually about 0.34% while the charges limit in risk.ts needs about
   * 0.71%, so almost no signal can be approved. On (experiment biggerMoves):
   * setups run on 15m candles and a 5m candle only times the entry; the stop
   * goes beyond the latest 15m swing and never closer than the charges need;
   * the whole position has one target at the first level ahead that is
   * worth the stop (R1 to R3 for a buy, S1 to S3 for a sell). VWAP exit, time stop and trailing are not used.
   */
  biggerMoves: {
    enabled: false as boolean,
    /** 5m candles the entry order stays valid. */
    entryValidCandles: 3,
    /** Smallest target, in multiples of the stop. */
    minTargetR: 2,
    /** Gap beyond the swing, in percent of price. */
    bufferPct: 0.05,
    /** Room above the closest stop: a target far away adds a little to the charges. */
    minStopMargin: 1.05,
  },
  /**
   * Stop and target from the average candle size (ATR_STOP, ATR_TARGET,
   * ATR_COST). Off: `stop` and `targets`, or `biggerMoves` when that is on. On
   * (experiment atrPlan): the stop is the widest of the two ATR distances, the
   * setup's own level and the closest stop the charges limit allows; one
   * target, a multiple of the 15m ATR. With `biggerMoves` on too, setups are
   * still found on 15m candles and this sets their stop and target.
   */
  atrPlan: {
    enabled: false as boolean,
    /** Stop distance in 5m ATRs and in 15m ATRs; the larger one counts. */
    stopAtr5: 2,
    stopAtr15: 1.5,
    /** Target distance in 15m ATRs. */
    targetAtr15: 3,
    /** Smallest target, in multiples of the stop; nearer means skip. */
    minTargetR: 1.5,
    /** Room above the closest stop: a target far away adds a little to the charges. */
    minStopMargin: 1.05,
  },
  /**
   * Daily movers (scanner). Off: not checked. On (experiment dailyMovers): a
   * stock is only watched when, on at least `minDays` of its last `days`
   * trading days, it ranged `minRangePct` or more and traded
   * `minTurnoverCrore` or more. An average can hide one wild day; this cannot.
   */
  dailyMovers: {
    enabled: false as boolean,
    days: 10,
    minDays: 8,
    /** High minus low, in percent of the close. */
    minRangePct: 1.5,
    /** Close x volume, in crore rupees. */
    minTurnoverCrore: 100,
  },
  /**
   * Morning plan (MP_*). Off: not used. On (experiment morningPlan): it takes
   * the place of every other setup. The scanner picks `stocks` stocks, each
   * gets a buy and a sell level, a stop and a target before the open, and only
   * the first `maxTrades` that break their level with confirmation are traded.
   * Nothing is entered before the first `rangeMinutes` are over.
   */
  morningPlan: {
    enabled: false as boolean,
    /** Stocks prepared each morning. */
    stocks: 10,
    /** Trades taken from the list per day; risk.ts may allow fewer at once. */
    maxTrades: 3,
    /** First minutes of the session: no entry; the level must clear their range. */
    rangeMinutes: 15,
    /** Last 5m close that may trigger. */
    until: '13:00',
    /** Stop and target distance, as a share of the usual daily move (ATR). */
    stopAtrDaily: 0.25,
    targetAtrDaily: 0.5,
    /** Room above the closest stop the charges allow. */
    minStopMargin: 1.05,
    /** Volume of the breaking candle against usual for that time of day. */
    minVolRatio: 1.5,
    /** Furthest the price may be past the level, in stop distances. */
    maxChaseR: 0.5,
    /** How far past the close the limit order may pay (a fraction). */
    entryOffsetPct: 0.0005,
  },
  /**
   * Needs morningPlan. Compares the day's prepared stocks in one table, trades
   * the best `morningPlan.maxTrades` and keeps the rest as reserves.
   */
  planRank: {
    enabled: false as boolean,
    /**
     * PROFIT: planned profit at the target. EXPECTED: average result of the
     * stock's own past breaks. SCANNER: the scanner's order.
     */
    by: 'PROFIT' as string,
    /** Rupees shared equally by the picks; risk.ts still caps every order. */
    budget: 100_000,
    /** Least planned profit after charges and slippage, in rupees. */
    minProfit: 240,
    /** Expected slippage of the round trip, in percent of the trade value. */
    slippagePct: 0.15,
    /** From this time a reserve may take a place no pick has used. */
    reserveFrom: '11:00',
    /** Past breaks the average of the whole list counts as (EXPECTED). */
    priorBreaks: 20,
  },
  /**
   * Move on to the next level (experiment nextLevel). Works on trades with one
   * target, so it needs `biggerMoves`. Off: the target closes the trade. On: a
   * 5m close beyond a level (R1, R2, ... for a buy) with strong volume moves
   * the stop up behind that level, and at the target the trade goes on to the
   * next level. Without that close the profit is taken. All in % of price.
   */
  nextLevel: {
    enabled: false as boolean,
    /** Volume of the breaking 5m candle, against usual. */
    minVolRatio: 1.2,
    /** The stop goes this far behind a broken level. */
    stopBehindPct: 0.2,
    /** Once the target is touched, the stop moves to this far behind it. */
    lockPct: 0.25,
    /** The new target stays this far before the next level. */
    beforeLevelPct: 0.1,
    /** The next target must be at least this far from the price. */
    minNextPct: 0.4,
  },
  /**
   * Volume exit (experiment volumeExit). Off: volume is only used to enter.
   * On: close the trade when a heavy, solid 5m candle closes against it and
   * beyond the candle before. Practice trades are left alone.
   */
  volumeExit: {
    enabled: false as boolean,
    minVolRatio: 1.8,
    minBodyPct: 0.5,
  },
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
