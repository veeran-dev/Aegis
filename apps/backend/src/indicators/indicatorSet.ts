import { rules, type RulesConfig } from '../config/rules';
import type { Candle } from '../types/candle';
import type { IntradayTimeframe } from '../types/core';
import type { IndicatorSnapshot } from '../types/indicators';
import { Adx } from './adx';
import { Atr } from './atr';
import { Ema } from './ema';
import { Rsi } from './rsi';
import { VolumeProfile } from './volumeProfile';
import { VolumeSma } from './volume';
import { SessionVwap } from './vwap';

/**
 * All indicators for one symbol and timeframe, advanced one closed candle at
 * a time. Pure and deterministic: the same candle sequence always yields the
 * same snapshots. Strategy indicators gate `ready`; supplemental ADX may
 * still be warming after the snapshot is ready.
 */
export class IndicatorSet {
  private readonly vwap = new SessionVwap();
  private readonly ema9: Ema;
  private readonly ema20: Ema;
  private readonly rsi: Rsi;
  private readonly atr: Atr;
  private readonly adx: Adx;
  private readonly volume: VolumeSma;

  constructor(
    private readonly symbol: string,
    private readonly timeframe: IntradayTimeframe,
    config: RulesConfig = rules,
    /** Usual volume per slot from previous sessions (time-of-day ratio). */
    private readonly profile: VolumeProfile = VolumeProfile.EMPTY,
  ) {
    this.ema9 = new Ema(config.ema.fast);
    this.ema20 = new Ema(config.ema.slow);
    this.rsi = new Rsi(config.rsi.period);
    this.atr = new Atr(config.atr.period);
    this.adx = new Adx(config.adx.period);
    this.volume = new VolumeSma(config.volume.smaPeriod);
  }

  update(candle: Candle): IndicatorSnapshot {
    this.vwap.update(candle);
    this.ema9.update(candle.close);
    this.ema20.update(candle.close);
    this.rsi.update(candle.close);
    this.atr.update(candle);
    this.adx.update(candle);
    this.volume.update(candle.volume);

    const volSma20 = this.volume.value();
    const usual = this.profile.forSlot(candle.start);
    const range = candle.high - candle.low;
    return {
      symbol: this.symbol,
      timeframe: this.timeframe,
      ts: candle.end,
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close,
      volume: candle.volume,
      vwap: this.vwap.value(),
      ema9: this.ema9.value(),
      ema20: this.ema20.value(),
      rsi14: this.rsi.value(),
      atr14: this.atr.value(),
      adx14: this.adx.value(),
      volSma20,
      volRatio: volSma20 > 0 ? candle.volume / volSma20 : Number.NaN,
      volRatioTod:
        usual && usual.median > 0 ? candle.volume / usual.median : Number.NaN,
      volTodSessions: usual?.sessions ?? 0,
      candleBodyPct:
        range > 0 ? Math.abs(candle.close - candle.open) / range : 0,
      ready:
        this.ema9.isReady() &&
        this.ema20.isReady() &&
        this.rsi.isReady() &&
        this.atr.isReady() &&
        this.volume.isReady(),
      dirty: candle.dirty,
    };
  }
}
