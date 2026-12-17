import { InProcessBus } from '../bus/inProcessBus';
import { istDayStart } from '../clock/ist';
import { SimClock } from '../clock/simClock';
import type { AppLogger } from '../logger/appLogger';
import type { Candle } from '../types/candle';
import { MemoryCandleRepository } from './candleRepository';
import type { KiteTickEvent } from './kiteTickerAdapter';
import { MarketPipeline, type MarketPipelineStats } from './marketPipeline';
import { sessionFor } from './sessionBuckets';

export interface ReplayResult {
  candles5m: Candle[];
  candles15m: Candle[];
  stats: MarketPipelineStats;
}

const silentLogger: AppLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => silentLogger,
};

const PRE_OPEN_START_MINUTES = 9 * 60;

/**
 * Runs recorded ticks (one IST day, ordered by exchange time) through the
 * live market-data pipeline under a simulated clock and returns the candles
 * it produced. Same input, same output: nothing here reads the wall clock.
 */
export async function replayTicks(
  events: readonly KiteTickEvent[],
  symbols: readonly string[],
): Promise<ReplayResult> {
  const firstStamp = events[0]?.exchangeTimestamp;
  if (!firstStamp) throw new Error('Nothing to replay: no timestamped ticks');
  const firstTick = new Date(firstStamp);

  const dayStart = istDayStart(firstTick).getTime();
  const preOpen = dayStart + PRE_OPEN_START_MINUTES * 60_000;
  const clock = new SimClock(new Date(Math.min(preOpen, firstTick.getTime())));
  const bus = new InProcessBus(clock, 'replay', silentLogger);
  const repository = new MemoryCandleRepository();
  const pipeline = new MarketPipeline({
    clock,
    bus: bus.forModule('market-data'),
    repository,
    logger: silentLogger,
  });

  pipeline.start(symbols);
  pipeline.handleEvent({ type: 'status', status: 'connected' });
  for (const event of events) {
    if (event.exchangeTimestamp === null) continue;
    const at = new Date(event.exchangeTimestamp);
    if (at.getTime() > clock.now().getTime()) clock.advanceTo(at);
    pipeline.handleEvent(event);
  }
  const { close } = sessionFor(firstTick);
  clock.advanceTo(new Date(close.getTime() + 5_000));
  await pipeline.stop();

  return {
    candles5m: repository.all('5m'),
    candles15m: repository.all('15m'),
    stats: pipeline.stats(),
  };
}
