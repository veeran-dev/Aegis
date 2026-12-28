import type { BusObserver } from '../bus/bus';
import type { AnyEnvelope } from '../bus/envelope';
import type { BusEventType } from '../bus/events';
import { formatIst } from '../clock/ist';
import type { AppLogger, LogFields } from './appLogger';
import { rankText } from '../shared/planText';

export type TraceLevel = 'debug' | 'info' | 'warn' | 'error';

export interface TraceLine {
  level: TraceLevel;
  message: string;
  fields: LogFields;
}

export interface FlowTracerOptions {
  /** Log one tick in every N at debug (0 = never). Default 0. */
  tickSampleEvery?: number;
}

/** Decisions and state changes: always visible at info. */
const INFO_EVENTS: ReadonlySet<BusEventType> = new Set<BusEventType>([
  'signal.created',
  'signal.expired',
  'risk.approved',
  'risk.rejected',
  'order.updated',
  'position.opened',
  'position.updated',
  'position.closed',
  'killswitch.tripped',
  'regime.updated',
  'watchlist.selected',
  'plan.ready',
  'levels.ready',
  'news.scored',
  'candle.repaired',
]);

const time = (date: Date): string => formatIst(date).slice(11, 19);

/**
 * Describes one bus event as a single log line: who emitted it, what it
 * carries, and the correlationId that ties signal -> risk -> order -> position.
 * Pure; returns undefined for events that are not traced (unsampled ticks).
 */
export function describeEvent(
  envelope: AnyEnvelope,
  tickSeq = 0,
  options: FlowTracerOptions = {},
): TraceLine | undefined {
  const base: LogFields = {
    flow: envelope.type,
    source: envelope.source,
    ...(envelope.correlationId
      ? { correlationId: envelope.correlationId }
      : {}),
  };
  const level: TraceLevel = INFO_EVENTS.has(envelope.type) ? 'info' : 'debug';
  const line = (message: string, fields: LogFields = {}): TraceLine => ({
    level,
    message: `[flow] ${envelope.type}: ${message}`,
    fields: { ...base, ...fields },
  });

  switch (envelope.type) {
    case 'tick': {
      const every = options.tickSampleEvery ?? 0;
      if (every <= 0 || tickSeq % every !== 0) return undefined;
      const t = envelope.payload;
      return line(`${t.symbol} ${t.price}`, { symbol: t.symbol });
    }
    case 'candle.closed': {
      const c = envelope.payload;
      return line(
        `${c.symbol} ${c.timeframe} ${time(c.start)} O${c.open} H${c.high} L${
          c.low
        } C${c.close} V${c.volume}${c.dirty ? ' DIRTY' : ''}`,
        { symbol: c.symbol, timeframe: c.timeframe, dirty: c.dirty },
      );
    }
    case 'candle.repaired': {
      const r = envelope.payload;
      return line(`${r.symbol} ${time(r.from)}-${time(r.to)}`, {
        symbol: r.symbol,
      });
    }
    case 'feed.health':
      return line(envelope.payload.state, {
        staleSymbols: envelope.payload.staleSymbols,
      });
    case 'levels.ready':
    case 'levels.updated':
      return line(
        `${envelope.payload.length} symbols: ${envelope.payload
          .map((l) => `${l.symbol}(${l.dayType})`)
          .join(', ')}`,
      );
    case 'indicators.updated': {
      const s = envelope.payload;
      return line(
        `${s.symbol} ${s.timeframe} ${time(s.ts)} close ${s.close} vwap ${round(
          s.vwap,
        )} ema9 ${round(s.ema9)} ema20 ${round(s.ema20)} rsi ${round(
          s.rsi14,
        )} atr ${round(s.atr14)} volRatio ${round(s.volRatio)} ready ${
          s.ready
        }${s.dirty ? ' DIRTY' : ''}`,
        { symbol: s.symbol, timeframe: s.timeframe },
      );
    }
    case 'news.scored':
      return line(`${envelope.payload.symbol}`, {
        symbol: envelope.payload.symbol,
      });
    case 'regime.updated':
      return line(`${envelope.payload.regime} at ${time(envelope.payload.at)}`);
    case 'rule.evaluated': {
      const e = envelope.payload;
      const failed = e.results.filter((r) => r.required && !r.passed);
      return line(
        `${e.symbol} ${time(e.ts)} ${e.outcome} layer ${e.layer}${
          e.reason ? ` (${e.reason})` : ''
        }`,
        {
          symbol: e.symbol,
          failed: failed.map((r) => `${r.id}: ${r.detail}`),
        },
      );
    }
    case 'signal.created': {
      const s = envelope.payload;
      return line(
        `${s.symbol} ${s.side} ${s.setup} ${s.entryType} entry ${s.entry} stop ${s.stopLoss} t1 ${s.t1} t2 ${s.t2} x${s.sizeMultiplier}`,
        { symbol: s.symbol, signalId: s.id },
      );
    }
    case 'signal.expired':
      return line(envelope.payload.reason, {
        signalId: envelope.payload.signalId,
      });
    case 'risk.approved':
    case 'risk.rejected': {
      const { signal, decision } = envelope.payload;
      const failed = decision.checks.filter((c) => !c.passed);
      return line(
        `${signal.symbol} qty ${decision.quantity}${
          failed.length > 0
            ? ` failed ${failed.map((c) => c.id).join(',')}`
            : ''
        }`,
        {
          symbol: signal.symbol,
          checks: decision.checks.map(
            (c) => `${c.id} ${c.passed ? 'PASS' : 'FAIL'}: ${c.detail}`,
          ),
        },
      );
    }
    case 'killswitch.tripped':
      return line(envelope.payload.reason);
    case 'order.updated': {
      const o = envelope.payload;
      return line(
        `${o.symbol} ${o.kind} ${o.side} ${o.orderType} qty ${o.quantity} ${
          o.status
        }${o.price !== undefined ? ` price ${o.price}` : ''}${
          o.triggerPrice !== undefined ? ` trigger ${o.triggerPrice}` : ''
        } filled ${o.filledQty}${
          o.avgPrice !== undefined ? ` @ ${o.avgPrice}` : ''
        }${o.reason ? ` (${o.reason})` : ''}`,
        { symbol: o.symbol, orderId: o.id },
      );
    }
    case 'position.opened':
    case 'position.updated':
    case 'position.closed': {
      const p = envelope.payload;
      return line(
        `${p.symbol} ${p.side} ${p.state} qty ${p.quantity} entry ${
          p.entryPrice
        } stop ${p.stopLoss}${
          p.exitPrice !== undefined ? ` exit ${p.exitPrice}` : ''
        }${p.exitReason ? ` (${p.exitReason})` : ''} realized ${round(
          p.realizedPnl,
        )}`,
        { symbol: p.symbol, positionId: p.id },
      );
    }
    case 'pnl.updated':
      return line(
        `realized ${round(envelope.payload.realized)} unrealized ${round(
          envelope.payload.unrealized,
        )}`,
      );
    case 'system.alert': {
      const { level: alertLevel, message } = envelope.payload;
      return {
        level:
          alertLevel === 'critical' || alertLevel === 'error'
            ? 'error'
            : alertLevel === 'warn'
            ? 'warn'
            : 'info',
        message: `[flow] system.alert: ${message}`,
        fields: base,
      };
    }
    case 'watchlist.selected':
      return line(
        `${envelope.payload.stage}: ${envelope.payload.selected.join(', ')}`,
      );
    case 'plan.ready':
      return line(
        `${envelope.payload.stage}: ${envelope.payload.plans
          .map((p) =>
            p.reason
              ? `${p.symbol} no plan (${p.reason})`
              : `${p.symbol} ${p.sides
                  .map(
                    (s) =>
                      `${s.side} ${round(s.level)} stop ${s.stop} target ${
                        s.target
                      }`,
                  )
                  .join(', ')}${p.rank ? ` [${rankText(p)}]` : ''}`,
          )
          .join('; ')}`,
      );
  }
}

function round(value: number): number {
  return Number.isFinite(value) ? Math.round(value * 100) / 100 : value;
}

/** Writes one log line per bus event (see `describeEvent`). */
export function attachFlowTracer(
  bus: BusObserver,
  logger: AppLogger,
  options: FlowTracerOptions = {},
): void {
  let ticks = 0;
  bus.onAny((envelope) => {
    if (envelope.type === 'tick') ticks += 1;
    const line = describeEvent(envelope, ticks, options);
    if (line) logger[line.level](line.message, line.fields);
  });
}
