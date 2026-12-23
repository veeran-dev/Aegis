import { rules, type RulesConfig } from '../../config/rules';
import type { RuleResult } from '../../types/signal';
import type { StockContext } from '../context';
import { nextLevelBeyond } from '../levelsUtil';
import { fmt, rule } from '../rule';
import { mirrorRsi, type Direction } from '../../shared/direction';

/** Absorbs floating-point noise when the target sits exactly on the limit. */
const EPSILON = 1e-9;

export interface FilterInput {
  ctx: StockContext;
  dir: Direction;
  entry: number;
  risk: number;
  /** Final target after the level offset and tick rounding (Layer 6). */
  t2: number;
  /** Sector of the symbol (undefined when unknown). */
  sector: string | undefined;
  /** Sectors of other symbols with an open position or a waiting entry. */
  openSectors: ReadonlySet<string>;
  /** Candles since the last stop-out on this symbol today, if any. */
  candlesSinceStopOut: number | undefined;
}

/** Layer 4: confirmation filters F1-F8 (rules section 7). All must pass. */
export function runFilters(
  input: FilterInput,
  config: RulesConfig = rules,
): RuleResult[] {
  const { ctx, dir, entry, risk, t2 } = input;
  const c = ctx.candle;
  const atr5 = c.atr14;
  const f = config.filters;

  const rsi = mirrorRsi(c.rsi14, dir);
  const rsiLimit = dir.sign === 1 ? f.rsiMax : 100 - f.rsiMinShort;

  const nextLevel = nextLevelBeyond(dir, entry, ctx.levels.zones, atr5);
  const room =
    nextLevel === undefined ? undefined : dir.distance(nextLevel, entry);

  // Measured on the target itself, so what passes here also passes the risk
  // manager's reward/risk check.
  const targetR = dir.distance(t2, entry) / risk;

  const vwapDistance = Math.abs(c.close - c.vwap);
  const range = c.high - c.low;
  const newsAgainst = dir.sign * ctx.newsScore;

  return [
    rule(
      'F1',
      rsi < rsiLimit,
      `RSI ${fmt(c.rsi14)} (${
        dir.sign === 1 ? 'must be below' : 'must be above'
      } ${fmt(dir.sign === 1 ? f.rsiMax : f.rsiMinShort)})`,
    ),
    rule(
      'F2',
      room === undefined || targetR >= f.minRoomR - EPSILON,
      room === undefined
        ? 'no level in the way'
        : `room ${fmt(room)} to level ${fmt(
            nextLevel ?? Number.NaN,
          )} puts the target at ${fmt(targetR)}R (needs ${f.minRoomR}R)`,
    ),
    rule(
      'F3',
      vwapDistance <= f.maxVwapDistAtr * atr5,
      `distance from VWAP ${fmt(vwapDistance)} <= ${fmt(
        f.maxVwapDistAtr * atr5,
      )}`,
    ),
    rule(
      'F4',
      newsAgainst > -f.newsBlock,
      `news score ${fmt(ctx.newsScore)} (block when against the trade beyond ${
        f.newsBlock
      })`,
    ),
    // Spread and ask/bid depth need the order quantity, which only the risk
    // manager knows; it enforces them as SPREAD_CHECK at sizing time.
    rule(
      'F5',
      true,
      'spread and depth are enforced by the risk manager',
      false,
    ),
    rule(
      'F6',
      input.sector === undefined || !input.openSectors.has(input.sector),
      input.sector === undefined
        ? 'sector unknown, not checked'
        : `sector ${input.sector}, open sectors ${
            [...input.openSectors].join(',') || 'none'
          }`,
    ),
    rule(
      'F7',
      input.candlesSinceStopOut === undefined ||
        input.candlesSinceStopOut >= f.cooldownCandles,
      input.candlesSinceStopOut === undefined
        ? 'no stop-out today'
        : `${input.candlesSinceStopOut} candles since the last stop-out (cooldown ${f.cooldownCandles})`,
    ),
    rule(
      'F8',
      range <= f.spikeAtr * atr5,
      `candle range ${fmt(range)} <= ${fmt(f.spikeAtr * atr5)} (${
        f.spikeAtr
      } x ATR5)`,
    ),
  ];
}
