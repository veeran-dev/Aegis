/**
 * Plain-language names for signal rules and risk checks, for the dashboard.
 * The stored `detail` keeps the numbers ("volume ratio 0.27 >= 1.8"); this
 * says what the rule means. Unknown ids fall back to the id itself.
 */
export const RULE_LABELS: Readonly<Record<string, string>> = {
  // Gates (layer 0)
  G1: 'Kill switch is on',
  G2: 'Market data feed not healthy',
  G3: 'Before 09:30 (opening range still forming)',
  G4: 'Past the cutoff for new entries',
  G5: 'Lunch window: only pullbacks allowed',
  G6: 'Daily trade limit reached',
  G7: 'Scheduled event within 15 minutes',
  G8: 'Nifty moved too fast (15-minute shock pause)',
  // Regime and bias
  R1: 'Nifty regime does not allow this direction',
  BIAS: 'Stock direction (bias) after the Nifty regime',
  // Opening range breakout
  A_WINDOW: 'Outside the ORB window',
  A_DAYTYPE: 'Day type: CPR says range day',
  A_GAP: 'Gap too large for an ORB',
  A1: 'Stock bias does not match the breakout side',
  A2: 'Opening range too small or too large',
  A3: 'No close beyond the opening range',
  A4: 'Breakout volume too low',
  A5: 'Close on the wrong side of VWAP',
  A6: 'Too far past the range to chase',
  // Level breakout
  B_WINDOW: 'Outside the breakout window',
  B_LUNCH: 'No breakouts in the lunch window',
  B1: 'Stock bias does not match the breakout side',
  B2: 'No key level to break',
  B3: 'Level not tested earlier, or already broken',
  B4: 'No close beyond the level',
  B5: 'Breakout volume too low',
  B6: 'Breakout candle body too small',
  B7: 'Not aligned with VWAP and the EMAs',
  // VWAP pullback
  C_WINDOW: 'Outside the pullback window',
  C1: 'Stock bias does not match the trend side',
  C1_TREND: 'No steady trend (EMA9 vs EMA20)',
  C2: 'No fresh high/low before the pullback',
  C3: 'Pullback never formed (or missed the VWAP zone)',
  C4: 'Pullback volume too high',
  C5: 'Pullback went too far past VWAP',
  C6: 'No trigger candle with volume',
  C7: 'RSI out of range',
  // Filters (layer 4)
  F1: 'RSI too stretched',
  F2: 'Not enough room to the next level',
  F3: 'Too far from VWAP (late entry)',
  F4: 'News against the trade',
  F5: 'Spread and depth (checked by risk)',
  F6: 'Already holding a stock in this sector',
  F7: 'Cooling down after a stop-out',
  F8: 'Signal candle is a spike',
  // Trade plan checks (off unless switched on in rules.ts)
  DAY_RANK: 'Not among the best watched stocks right now',
  ROOM: 'Not enough room left to move today',
  MIN_PROFIT: 'Planned profit after costs is too small',
  // Trades built for bigger moves (off unless switched on)
  BIG_ENTRY: 'Waiting for a 5-minute candle in the trade direction',
  BIG_STOP: 'Stop beyond the last swing would be too wide',
  BIG_TARGET: 'No target far enough within the usual daily move',
  BIG_COST: 'Charges too large for this stop',
  // Cost filter and ATR plan (off unless switched on)
  COST_MULTIPLE: 'Target too small for the cost of the trade',
  ATR_STOP: 'Stop from the average candle size would be too wide',
  ATR_TARGET: 'Stock too quiet: the ATR target is too near for the stop',
  ATR_COST: 'Charges too large for this stop',
  // Morning plan (off unless switched on)
  MP_LEVEL: 'Planned level broken',
  MP_CANDLE: 'Breaking candle closed the wrong way',
  MP_VOLUME: 'Not enough volume behind the break',
  MP_NIFTY: 'Nifty is not moving the same way',
  MP_CHASE: 'Price already too far past the level',
  MP_NEWS: 'News against the trade',
  MP_RESERVE: 'A reserve: the top picks go first',
  MP_LIMIT: "The day's trades are already taken",
  // Penalty scoring
  REGIME_FIT: 'Nifty not trending in the trade direction',
  C6_VOL: 'Trigger candle volume too low',
  SCORE: 'Too many warning signs',
  SCORE_SHADOW: 'Score (information only)',
  // Practice mode
  P1: 'Practice entry seen',
  P2: 'Candles missing since the open',
  P3: 'Nifty is not moving the same way',
  P4: 'Stop would be too far away',
  P5: 'News is against the trade',
  P6: 'Another stock in this sector is open',
  // Stop and targets (layers 5-6)
  S1: 'Stop attached',
  S2: 'Stop could not be placed beyond the structure',
  S3: 'Stop widened to the minimum',
  S4: 'Stop too wide for the setup (more than 1.5x ATR)',
  S5: 'Stop distance (checked by risk)',
  T1: 'First target',
  T2: 'Second target',
  T3: 'Next level too close for the second target',
  // Risk manager checks
  KILL_SWITCH: 'Kill switch is on',
  FEED_HEALTH: 'Market data feed not healthy',
  TIME_WINDOW: 'Outside trading hours for entries',
  SIGNAL_FRESH: 'Signal too old',
  STOP_LOSS_PRESENT: 'No stop on the signal',
  DAILY_LOSS_LIMIT: 'Daily loss limit reached',
  LOSS_STREAK: 'Too many losses in a row',
  MAX_TRADES_DAY: 'Daily trade limit reached',
  MAX_OPEN_POSITIONS: 'Too many open positions',
  ONE_POSITION_PER_SYMBOL: 'Already in a position in this stock',
  SECTOR_LIMIT:
    'A related stock is open or waiting to fill (same sector or group)',
  COOLDOWN: 'Cooling down after a stop-out',
  ASM_GSM: 'Stock is on the ASM/GSM surveillance list',
  HIGH_IMPACT_NEWS: 'High-impact news on this stock',
  MIN_STOP_DISTANCE: 'Stop too close',
  MAX_STOP_DISTANCE: 'Stop too far',
  MIN_REWARD_RISK: 'Reward too small for the risk',
  RISK_PER_TRADE: 'Risk per trade over the limit',
  QTY_POSITIVE: 'Position size rounds to zero',
  MAX_POSITION_VALUE: 'Position value over the limit',
  MARGIN_AVAILABLE: 'Not enough margin',
  CAPITAL_AVAILABLE: 'No capital left after the other trades',
  TOTAL_OPEN_RISK: 'All stops together would break the daily loss limit',
  COST_TO_RISK: 'Costs too high for the risk',
  PRICE_SANITY: 'Price looks wrong',
  SPREAD_CHECK: 'Bid-ask spread too wide',
  DEPTH_CHECK: 'Not enough order book depth',
  CIRCUIT_CHECK: 'Too close to the circuit limit',
};

export const SETUP_LABELS: Readonly<Record<string, string>> = {
  ORB: 'Opening range breakout',
  LEVEL_BREAKOUT: 'Level breakout',
  VWAP_PULLBACK: 'VWAP pullback',
  PRACTICE: 'Practice',
  PRACTICE_GAP: 'Practice: gap that keeps going',
  PRACTICE_ORB: 'Practice: first 30-minute breakout',
  MORNING_PLAN: 'Morning plan',
};

export const ruleLabel = (id: string): string => RULE_LABELS[id] ?? id;

export const setupLabel = (setup: string): string =>
  SETUP_LABELS[setup] ?? setup;

/** "Breakout volume too low (volume ratio 0.27 >= 1.8)". */
export function describeRule(id: string, detail?: string): string {
  const label = ruleLabel(id);
  return detail && detail !== label ? `${label} (${detail})` : label;
}
