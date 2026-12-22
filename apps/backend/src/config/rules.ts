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
     */
    dayTypeGate: 'CPR' as 'CPR' | 'CPR_OR_TREND',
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
  volume: { smaPeriod: 20 },
});

export type RulesConfig = typeof rules;
