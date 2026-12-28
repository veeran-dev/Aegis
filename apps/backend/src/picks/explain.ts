import type { Driver, FeatureName, MarketView, Prediction } from './types';

/** What a high and a low rank mean, in words. */
const WORDS: Record<FeatureName, [high: string, low: string]> = {
  move1: ['rose more than most stocks today', 'fell more than most today'],
  move5: ['one of the strongest over 5 days', 'one of the weakest over 5 days'],
  move20: ['strong over the last month', 'weak over the last month'],
  strength126: ['strong over 6 months', 'weak over 6 months'],
  above50: ['far above its 50-day average', 'far below its 50-day average'],
  closeInRange: ["closed near the day's high", "closed near the day's low"],
  volume: ['unusually heavy trading', 'unusually quiet trading'],
  fromHigh20: ['close to its 20-day high', 'far below its 20-day high'],
  fromHigh250: ['close to its 1-year high', 'far below its 1-year high'],
  dailyRange: ['moves a lot in a day', 'moves little in a day'],
  industry5: [
    'its industry is strong this week',
    'its industry is weak this week',
  ],
  move5InRegime: ['', ''],
  strengthInRegime: ['', ''],
};

function describe(driver: Driver, regime: MarketView['regime']): string {
  const sign = regime === 'STRONG' ? 1 : -1;
  if (driver.name === 'move5InRegime' || driver.name === 'strengthInRegime') {
    const base = driver.name === 'move5InRegime' ? 'move5' : 'strength126';
    const words = WORDS[base][driver.value * sign > 0 ? 0 : 1];
    return `${words} while the market is ${regime.toLowerCase()}`;
  }
  return WORDS[driver.name][driver.value > 0 ? 0 : 1];
}

/** One sentence on why the model leans this way. */
export function reasonFor(p: Prediction, market: MarketView): string {
  const why = p.drivers.map((d) => describe(d, market.regime)).join('; ');
  const lean = p.side === 'BUY' ? 'do better' : 'do worse';
  const when = p.kind === 'INTRADAY' ? 'the next day' : 'the next 10 days';
  return `Stocks like this tended to ${lean} than the average stock over ${when}: ${why}.`;
}
