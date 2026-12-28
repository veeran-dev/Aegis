import type { SwingConfig } from '../config/swing';
import {
  openResult,
  passedOver,
  type PeriodResult,
  type ResultRow,
  type TestSummary,
} from './backtest';
import type { DayRecord, MonthList } from './ports';
import type { AccountState, ClosedTrade, ExitReason } from './types';

const money = (value: number): string =>
  `${value < 0 ? '-' : ''}₹${Math.abs(value).toLocaleString('en-IN', {
    maximumFractionDigits: 0,
  })}`;
const percent = (value: number): string =>
  `${value >= 0 ? '+' : ''}${(value * 100).toFixed(1)}%`;
const REASONS: Record<ExitReason, string> = {
  RANK: 'no longer among the strongest',
  WEAK_MARKET: 'weak market',
  STOP: 'emergency stop',
};

/** Left-aligned first column, right-aligned others. */
function table(rows: string[][]): string {
  const widths = rows[0].map((_, i) =>
    Math.max(...rows.map((r) => r[i].length)),
  );
  return rows
    .map((row) =>
      row
        .map((cell, i) =>
          i === 0 ? cell.padEnd(widths[i]) : cell.padStart(widths[i]),
        )
        .join('  ')
        .trimEnd(),
    )
    .join('\n');
}

/** The monthly list: market, order, and what the account would do. */
export function formatList(list: MonthList, cfg: SwingConfig): string {
  const { ranking, plan, shares } = list;
  const { market } = ranking;
  const buys = new Set(plan.buys);
  const sells = new Map(plan.sells.map((s) => [s.symbol, s.reason]));
  const lines = [
    `Market: ${cfg.rule.marketSymbol} ${market.close.toFixed(2)}, ${
      cfg.rule.marketAverageSessions
    }-day average ${market.average.toFixed(2)}: ${
      market.strong ? 'strong, shares allowed' : 'weak, stay in cash'
    }`,
    '',
    table([
      ['Rank', 'Share', 'Close', '6-month move', 'Action'],
      ...shares
        .slice(0, cfg.rule.keepRank)
        .map((s) => [
          String(s.rank),
          s.symbol,
          s.close.toFixed(2),
          percent(s.strength),
          buys.has(s.symbol)
            ? 'BUY'
            : sells.has(s.symbol)
            ? 'SELL'
            : s.surveillance
            ? 'skip, on ASM/GSM list'
            : '',
        ]),
    ]),
  ];
  const further = plan.buys.filter(
    (b) => !shares.slice(0, cfg.rule.keepRank).some((s) => s.symbol === b),
  );
  if (further.length) lines.push('', `Also BUY: ${further.join(', ')}`);
  if (plan.sells.length) {
    lines.push(
      '',
      `SELL: ${plan.sells
        .map((s) => `${s.symbol} (${REASONS[s.reason]})`)
        .join(', ')}`,
    );
  }
  return lines.join('\n');
}

export function formatAccount(
  state: AccountState,
  start: { capital: number; marketClose?: number },
  marketClose?: number,
): string {
  const gain = state.equity / start.capital - 1;
  const market =
    marketClose && start.marketClose ? marketClose / start.marketClose - 1 : 0;
  const lines = [
    `Paper account on ${state.date}: ${money(state.equity)} (${percent(
      gain,
    )} after charges)`,
    `Nifty ETF over the same days: ${percent(market)}`,
    `Cash ${money(state.cash)}, charges so far ${money(
      state.chargesPaid,
    )}, below peak ${percent(state.equity / state.peak - 1)}`,
  ];
  if (state.buyingPaused) {
    lines.push(
      'Buying is PAUSED. Run `npm run swing -- --resume` to allow it.',
    );
  }
  if (state.holdings.length) {
    lines.push(
      '',
      table([
        ['Share', 'Qty', 'Bought', 'Price', 'Last', 'Stop', 'Result'],
        ...state.holdings.map((h) => [
          h.symbol,
          String(h.quantity),
          h.entryDate,
          h.entryPrice.toFixed(2),
          h.lastPrice.toFixed(2),
          h.stop.toFixed(2),
          money(openResult(h)),
        ]),
      ]),
    );
  } else lines.push('', 'No shares held.');
  return lines.join('\n');
}

function formatTrade(t: ClosedTrade): string {
  return `${t.exitDate}  SOLD    ${t.symbol}  ${
    t.quantity
  } at ${t.exitPrice.toFixed(2)}, ${REASONS[t.reason]}. Net ${money(
    t.netPnl,
  )} after ₹${t.charges} charges`;
}

/** What happened on the days this run added. */
export function formatDays(records: readonly DayRecord[]): string {
  const lines: string[] = [];
  for (const { state, closed, notes, list } of records) {
    lines.push(...closed.map(formatTrade));
    for (const h of state.holdings) {
      if (h.entryDate === state.date) {
        lines.push(
          `${state.date}  BOUGHT  ${h.symbol}  ${
            h.quantity
          } at ${h.entryPrice.toFixed(2)}, stop ${h.stop.toFixed(2)}`,
        );
      }
    }
    lines.push(...notes.map((n) => `${state.date}  NOTE    ${n}`));
    if (list) lines.push(`${state.date}  LIST    monthly list made`);
  }
  return lines.join('\n');
}

/** One month-end decision on a few lines, for the log of a test. */
export function formatDecision(
  record: DayRecord,
  surveillanceFrom: string,
): string {
  if (!record.list) return '';
  const { ranking, plan } = record.list;
  const { market, date } = ranking;
  const names = (list: readonly { symbol: string }[]) =>
    list.map((s) => s.symbol).join(', ');
  const lines = [
    `market ${market.strong ? 'strong' : 'weak'}, NIFTYBEES ${percent(
      market.close / market.average - 1,
    )} from its average`,
  ];
  if (plan.buys.length) lines.push(`buy ${plan.buys.join(', ')}`);
  for (const reason of Object.keys(REASONS) as ExitReason[]) {
    const sells = plan.sells.filter((s) => s.reason === reason);
    if (sells.length) lines.push(`sell ${names(sells)}: ${REASONS[reason]}`);
  }
  if (record.state.buyingPaused) lines.push('buying is paused');
  else if (!plan.buys.length && !plan.sells.length) {
    lines.push('nothing to buy or sell');
  }
  const passed = passedOver(record);
  if (passed.length) {
    lines.push(
      `not approved (on ASM/GSM list, or one share costs too much): ${names(
        passed,
      )}`,
    );
  }
  if (date < surveillanceFrom) lines.push('no ASM/GSM list for this date');
  return lines
    .map((line, i) => `${date}  ${i === 0 ? 'LIST  ' : '      '}  ${line}`)
    .join('\n');
}

/** The columns of the intraday comparison. */
export function formatResultRows(rows: readonly ResultRow[]): string {
  const count = (value?: number) => (value === undefined ? '-' : String(value));
  const amount = (value?: number) =>
    value === undefined ? '-' : value.toFixed(2);
  return table([
    [
      'run',
      'days',
      'signals',
      'approved',
      'trades',
      'win%',
      'gross ₹',
      'charges ₹',
      'net ₹',
      'net R',
      'max DD ₹',
    ],
    ...rows.map((r) => [
      r.label,
      count(r.days),
      count(r.signals),
      count(r.approved),
      count(r.trades),
      r.trades ? String(Math.round((r.wins / r.trades) * 100)) : '-',
      amount(r.gross),
      amount(r.charges),
      amount(r.net),
      amount(r.netR),
      amount(r.maxDrawdown),
    ]),
  ]);
}

export function formatPeriods(
  title: string,
  results: readonly PeriodResult[],
): string {
  return table([
    [
      title,
      'Swing',
      'Nifty ETF',
      'Ahead',
      'Bought',
      'Sold',
      'Charges',
      'Held',
      'Account',
    ],
    ...results.map((r) => [
      r.period,
      percent(r.account),
      percent(r.market),
      percent(r.account - r.market),
      String(r.bought),
      String(r.sold),
      money(r.charges),
      String(r.held),
      money(r.equity),
    ]),
  ]);
}

export function formatSummary(s: TestSummary): string {
  const wins = s.trades.filter((t) => t.netPnl > 0);
  const average = (list: readonly ClosedTrade[]) =>
    list.length
      ? money(list.reduce((sum, t) => sum + t.netPnl, 0) / list.length)
      : '-';
  const reasons = (Object.keys(REASONS) as ExitReason[])
    .map((r) => [r, s.trades.filter((t) => t.reason === r).length] as const)
    .filter(([, n]) => n > 0)
    .map(([r, n]) => `${n} ${REASONS[r]}`);
  const lines = [
    `From ${s.from} to ${s.to}, after charges`,
    table([
      ['', 'Swing', 'Nifty ETF'],
      ['Total', percent(s.account), percent(s.market)],
      ['Worst fall', percent(s.accountFall), percent(s.marketFall)],
    ]),
    `Account: ${money(s.start)} became ${money(s.end)}, charges ${money(
      s.charges,
    )}`,
    `Ahead of the Nifty ETF in ${s.monthsAhead} of ${s.months} months`,
    s.trades.length
      ? `Closed trades: ${s.trades.length}, ${Math.round(
          (wins.length / s.trades.length) * 100,
        )}% won. Average winner ${average(wins)}, average loser ${average(
          s.trades.filter((t) => t.netPnl <= 0),
        )}`
      : 'No closed trades',
  ];
  if (reasons.length) lines.push(`Sold because: ${reasons.join(', ')}`);
  if (s.pausedOn) {
    lines.push(
      `Buying was paused from ${s.pausedOn}, because the account fell to its limit. Nothing was bought after that. Add --keep-buying to see the rule without the pause.`,
    );
  }
  return lines.join('\n');
}
