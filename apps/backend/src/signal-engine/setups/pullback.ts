import { istMinutesOfDay, parseHhmm } from '../../clock/ist';
import { rules, type RulesConfig } from '../../config/rules';
import type { IndicatorSnapshot } from '../../types/indicators';
import type { Side } from '../../types/core';
import type { RuleResult } from '../../types/signal';
import type { SetupEvaluation, StockContext } from '../context';
import { failedRequired, fmt, rule } from '../rule';
import { isVeryLowVolume, scoringOn, soften } from '../scoring';
import { roundToTick } from '../tick';
import { directionOf, mirrorRsi, type Direction } from '../../shared/direction';
import { volumeRatio } from '../volumeRatio';

/**
 * Index of the latest swing extreme among `candles` (the highest high for
 * longs). The pullback is everything after it.
 */
function swingIndex(
  dir: Direction,
  candles: readonly IndicatorSnapshot[],
): number {
  const extreme = dir.best(...candles.map((x) => dir.favourable(x)));
  let index = 0;
  candles.forEach((x, i) => {
    if (dir.favourable(x) === extreme) index = i;
  });
  return index;
}

const average = (values: readonly number[]): number =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

/**
 * Setup C: VWAP/EMA pullback, trend continuation (rules section 6.3, rules
 * C1-C7). Applies 09:45-14:30, also in the lunch window and SIDEWAYS regime.
 */
export function evaluatePullback(
  ctx: StockContext,
  side: Side,
  config: RulesConfig = rules,
): SetupEvaluation {
  const dir = directionOf(side);
  const c = ctx.candle;
  const atr5 = c.atr14;
  const minutes = istMinutesOfDay(ctx.now);
  const p = config.pullback;

  const window = [
    rule(
      'C_WINDOW',
      minutes >= parseHhmm(config.time.entryStart) &&
        minutes <= parseHhmm(config.time.setupEnd),
      `pullback window ${config.time.entryStart}-${config.time.setupEnd}`,
    ),
  ];
  if (failedRequired(window).length > 0) {
    return { setup: 'VWAP_PULLBACK', eligible: false, results: window };
  }

  const w = ctx.window.slice(-p.lookback);
  const prev = w[w.length - 2];
  const trend = w.slice(-p.trendCandles);

  const results: RuleResult[] = [
    ...window,
    rule('C1', ctx.bias === dir.bias, `bias ${ctx.bias}, need ${dir.bias}`),
    rule(
      'C1_TREND',
      trend.length === p.trendCandles &&
        trend.every((x) => dir.beyond(x.ema9, x.ema20)),
      `EMA9 beyond EMA20 for the last ${p.trendCandles} candles`,
    ),
  ];

  // C2: the window made a new intraday extreme versus earlier in the day.
  const beforeWindow = ctx.window.slice(0, ctx.window.length - w.length);
  const windowExtreme = dir.best(...w.map((x) => dir.favourable(x)));
  const dayExtremeBefore =
    beforeWindow.length === 0
      ? undefined
      : dir.best(...beforeWindow.map((x) => dir.favourable(x)));
  results.push(
    rule(
      'C2',
      dayExtremeBefore === undefined ||
        dir.distance(windowExtreme, dayExtremeBefore) >= 0,
      `window extreme ${fmt(windowExtreme)} vs earlier ${fmt(
        dayExtremeBefore ?? Number.NaN,
      )}`,
    ),
  );

  // The pullback: candles after the swing extreme, before the trigger candle.
  const prior = w.slice(0, -1);
  const pullback =
    prior.length === 0 ? [] : prior.slice(swingIndex(dir, prior) + 1);
  if (pullback.length < 2) {
    results.push(
      rule('C3', false, `pullback has ${pullback.length} candles, need 2`),
    );
    return {
      setup: 'VWAP_PULLBACK',
      eligible: true,
      results: soften(results, config),
    };
  }

  const pullbackExtreme = dir.worst(...pullback.map((x) => dir.adverse(x)));
  const pullbackReadings = pullback.map((x) => volumeRatio(x, config));
  const pullbackVol = average(pullbackReadings.map((r) => r.value));
  const zoneNear = dir.shift(dir.best(c.vwap, c.ema9), 0.2 * atr5);
  const zoneFar = dir.back(c.ema20, 0.2 * atr5);
  results.push(
    rule(
      'C3',
      dir.distance(zoneNear, pullbackExtreme) >= 0 &&
        dir.distance(pullbackExtreme, zoneFar) >= 0,
      `pullback extreme ${fmt(pullbackExtreme)} inside zone [${fmt(
        zoneFar,
      )}, ${fmt(zoneNear)}]`,
    ),
    rule(
      'C4',
      pullbackVol < p.maxPbVolRatio,
      `pullback volume ratio ${fmt(pullbackVol)} < ${p.maxPbVolRatio} [${
        pullbackReadings[pullbackReadings.length - 1].basis === 'TIME_OF_DAY'
          ? 'usual for each slot'
          : 'last 20 candles'
      }, ${pullback.length} candles]`,
    ),
    rule(
      'C5',
      !pullback.some(
        (x) =>
          dir.distance(x.close, dir.back(c.vwap, p.maxBelowVwapAtr * atr5)) < 0,
      ),
      `no pullback close beyond VWAP by ${p.maxBelowVwapAtr} x ATR5`,
    ),
  );

  // The trigger needs all three; the detail says which part failed.
  const trigVol = volumeRatio(c, config);
  const candleWay = dir.beyond(c.close, c.open);
  const pastPrev =
    prev !== undefined && dir.beyond(c.close, dir.favourable(prev));
  const volOk = trigVol.value >= p.triggerVolRatio;
  const mark = (ok: boolean) => (ok ? 'ok' : 'FAIL');
  const prevWord = dir.side === 'BUY' ? 'high' : 'low';
  // With scoring on, the trigger is the candle itself; its volume is scored.
  const volScored = scoringOn(config);
  const triggered = candleWay && pastPrev && (volOk || volScored);
  const rsi = mirrorRsi(c.rsi14, dir);
  results.push(
    rule(
      'C6',
      triggered,
      `candle ${dir.side === 'BUY' ? 'green' : 'red'}: ${mark(
        candleWay,
      )}; close ${fmt(c.close)} ${
        dir.side === 'BUY' ? 'above' : 'below'
      } previous ${prevWord} ${
        prev ? fmt(dir.favourable(prev)) : 'n/a'
      }: ${mark(pastPrev)}; volume ratio ${fmt(trigVol.value)} >= ${
        p.triggerVolRatio
      }: ${mark(volOk)} [${trigVol.detail}]`,
    ),
    rule(
      'C7',
      rsi >= p.rsiMin && rsi <= p.rsiMax,
      `RSI ${fmt(c.rsi14)} (mirrored ${fmt(rsi)}) in [${p.rsiMin}, ${
        p.rsiMax
      }]`,
    ),
    ...(volScored
      ? [
          rule(
            'C6_VOL',
            volOk,
            `trigger volume ratio ${fmt(trigVol.value)} >= ${
              p.triggerVolRatio
            }`,
          ),
        ]
      : []),
  );
  const scored = soften(
    results,
    config,
    isVeryLowVolume(trigVol.value, p.triggerVolRatio, config) ? ['C6_VOL'] : [],
  );
  if (failedRequired(scored).length > 0) {
    return { setup: 'VWAP_PULLBACK', eligible: true, results: scored };
  }

  return {
    setup: 'VWAP_PULLBACK',
    eligible: true,
    results: scored,
    candidate: {
      setup: 'VWAP_PULLBACK',
      side: dir.side,
      entryType: 'STOP',
      entry: roundToTick(
        dir.shift(dir.favourable(c), ctx.tickSize),
        ctx.tickSize,
      ),
      structureStop: pullbackExtreme,
      validCandles: p.validCandles,
    },
  };
}
