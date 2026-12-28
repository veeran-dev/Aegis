import type { AnyEnvelope } from '../bus/envelope';
import { formatIst } from '../clock/ist';
import type { Position } from '../types/order';
import type { Signal } from '../types/signal';
import { tradeResults, type DayResult, type TradeResult } from './compare';
import { EXIT_LABELS } from './setupAnalysis';
import { rankText } from '../shared/planText';

const rupees = (value: number): string =>
  `${value < 0 ? '-' : ''}₹${Math.abs(value).toFixed(2)}`;

const percent = (from: number, to: number): string =>
  `${((Math.abs(to - from) / from) * 100).toFixed(2)}%`;

/** Which side opens the trade and which closes it, in plain words. */
const verbs = (side: Signal['side']) =>
  side === 'BUY' ? ['BOUGHT', 'SOLD'] : ['SOLD', 'BOUGHT BACK'];

/**
 * A replay in plain lines, in the order things happened: every signal, the
 * checks that accepted or refused it, fills, stop moves, exits and the result
 * after charges. With `refused`, also setups dropped before becoming a signal.
 */
export class ReplayLog {
  private readonly signals = new Map<string, Signal>();
  private readonly positions = new Map<string, Position>();

  constructor(
    private readonly write: (line: string) => void,
    private readonly options: { refused?: boolean } = {},
  ) {}

  /** Starts a new run of one day. */
  begin(title: string): void {
    this.signals.clear();
    this.positions.clear();
    this.write(title);
  }

  observe(event: AnyEnvelope): void {
    const line = (what: string, symbol: string, text: string) =>
      this.write(
        `  ${formatIst(new Date(event.ts)).slice(11, 16)}  ${what.padEnd(
          10,
        )} ${symbol.replace('NSE:', '').padEnd(12)} ${text}`,
      );
    switch (event.type) {
      case 'rule.evaluated': {
        const e = event.payload;
        if (!this.options.refused || e.outcome === 'SIGNAL' || e.layer < 4) {
          return;
        }
        const failed = e.results.filter((r) => r.required && !r.passed);
        const last = failed[failed.length - 1];
        return line(
          'NO SIGNAL',
          e.symbol,
          `${e.reason ?? 'refused'}${last ? ` (${last.detail})` : ''}`,
        );
      }
      case 'plan.ready': {
        const { stage, plans } = event.payload;
        for (const p of plans) {
          const text = rankText(p);
          if (!text) continue;
          line(stage === 'BEFORE_OPEN' ? 'RANK' : 'RANK 09:30', p.symbol, text);
        }
        for (const p of plans) {
          line(
            stage === 'BEFORE_OPEN' ? 'PLAN' : 'PLAN 09:30',
            p.symbol,
            p.reason
              ? `no plan: ${p.reason}`
              : p.sides
                  .map(
                    (s) =>
                      `${s.side} ${s.side === 'BUY' ? 'above' : 'below'} ${
                        s.level
                      } (${s.source}), stop ${s.stop}, target ${s.target}`,
                  )
                  .join(' | '),
          );
        }
        return;
      }
      case 'signal.created': {
        const s = event.payload;
        this.signals.set(s.id, s);
        const targets =
          s.t1 === s.t2
            ? `target ${s.t2} (${percent(s.entry, s.t2)})`
            : `targets ${s.t1} and ${s.t2} (${percent(s.entry, s.t2)})`;
        return line(
          'SIGNAL',
          s.symbol,
          `${s.side} ${s.setup}: entry ${s.entry}, stop ${
            s.stopLoss
          } (${percent(s.entry, s.stopLoss)}), ${targets}`,
        );
      }
      case 'risk.approved':
      case 'risk.rejected': {
        const { signal, decision } = event.payload;
        if (decision.approved) {
          return line(
            'ACCEPTED',
            signal.symbol,
            `all ${decision.checks.length} risk checks passed, ${decision.quantity} shares`,
          );
        }
        const failed = decision.checks.filter((c) => !c.passed);
        return line(
          'REJECTED',
          signal.symbol,
          failed.map((c) => `${c.id}: ${c.detail}`).join('; '),
        );
      }
      case 'signal.expired': {
        const signal = this.signals.get(event.payload.signalId);
        if (!signal) return;
        return line('NOT FILLED', signal.symbol, event.payload.reason);
      }
      case 'position.opened': {
        const p = event.payload;
        this.positions.set(p.id, p);
        return line(
          verbs(p.side)[0],
          p.symbol,
          `${p.quantity} shares at ${p.entryPrice.toFixed(2)}`,
        );
      }
      case 'position.updated': {
        const p = event.payload;
        const before = this.positions.get(p.id);
        this.positions.set(p.id, p);
        if (before && before.quantity !== p.quantity) {
          line('MORE', p.symbol, `now ${p.quantity} shares filled`);
        }
        if (before && before.stopLoss !== p.stopLoss) {
          line('STOP MOVED', p.symbol, `${before.stopLoss} to ${p.stopLoss}`);
        }
        if (before && before.t2 !== p.t2) {
          line('NEW TARGET', p.symbol, `${before.t2} to ${p.t2}`);
        }
        if (before?.state === 'OPEN_FULL' && p.state === 'OPEN_HALF_BE') {
          line('PART EXIT', p.symbol, 'first target reached');
        }
        return;
      }
      case 'position.closed': {
        const p = event.payload;
        const signal = this.signals.get(p.signalId);
        const [trade] = tradeResults(formatIst(p.openedAt).slice(0, 10), {
          positions: [p],
          signals: signal ? [signal] : [],
        });
        const reason = EXIT_LABELS[p.exitReason ?? ''] ?? p.exitReason;
        return line(
          verbs(p.side)[1],
          p.symbol,
          `at ${p.exitPrice?.toFixed(2) ?? '?'}, ${
            reason ?? 'closed'
          }. Gross ${rupees(trade.grossPnl)} - charges ${rupees(
            trade.charges,
          )} = net ${rupees(trade.netPnl)} (${trade.r.toFixed(2)}R)`,
        );
      }
      case 'killswitch.tripped':
        return this.write(`  KILL SWITCH: ${event.payload.reason}`);
      default:
        return;
    }
  }
}

/** One row per month: trades, win rate and money after charges. */
export function formatMonths(days: readonly DayResult[]): string {
  const months = new Map<string, { days: number; trades: TradeResult[] }>();
  for (const day of days) {
    const key = day.date.slice(0, 7);
    const month = months.get(key) ?? { days: 0, trades: [] };
    months.set(key, {
      days: month.days + 1,
      trades: [...month.trades, ...day.trades],
    });
  }
  const row = (cells: ReadonlyArray<string | number>) =>
    cells
      .map((c, i) => (i === 0 ? String(c).padEnd(10) : String(c).padStart(12)))
      .join('');
  const total = (list: readonly TradeResult[], key: 'netPnl' | 'charges') =>
    list.reduce((sum, t) => sum + t[key], 0).toFixed(2);
  const line = (name: string, count: number, list: readonly TradeResult[]) =>
    row([
      name,
      count,
      list.length,
      list.length === 0
        ? '-'
        : `${Math.round(
            (list.filter((t) => t.netPnl > 0).length / list.length) * 100,
          )}%`,
      total(list, 'charges'),
      total(list, 'netPnl'),
      list.length === 0
        ? '-'
        : `${(list.reduce((sum, t) => sum + t.r, 0) / list.length).toFixed(
            2,
          )}R`,
    ]);
  return [
    row(['month', 'days', 'trades', 'wins', 'charges ₹', 'net ₹', 'average']),
    ...[...months].map(([name, m]) => line(name, m.days, m.trades)),
    line(
      'all',
      days.length,
      days.flatMap((d) => d.trades),
    ),
  ].join('\n');
}
