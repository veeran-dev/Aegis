import 'dotenv/config';
import { createReadStream, existsSync } from 'node:fs';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { join, resolve } from 'node:path';
import { Pool } from 'pg';
import { formatIst } from '../src/clock/ist';
import { simulatorConfig, type SimSpeed } from '../src/config/simulator';
import { createAppLogger, type LogFields } from '../src/logger/appLogger';
import { listSimDays, loadSimDay } from '../src/simulator/dbDayLoader';
import { funnelBreak } from '../src/simulator/observer';
import {
  buildRunRules,
  overridableRules,
  RULE_EXPERIMENTS,
  RuleOverrideError,
} from '../src/simulator/ruleOverrides';
import { SimRunner, type SimState } from '../src/simulator/simRunner';

// Simulator: replays one recorded day through the whole trading pipeline in
// memory (PaperBroker, no broker, no DB writes) and serves a control API +
// live log stream for apps/simulator.
//
//   npm run sim                                   # server on 127.0.0.1:3100
//   npm run sim -- --date 2026-12-22 --symbol NSE:HAL [--set breakout.minVolRatio=1.2] [--experiment orbTrendGate]
//                                                 # headless: run once, print the report

const SPEEDS = Object.keys(simulatorConfig.speeds) as SimSpeed[];
const LOG_FLUSH_MS = 300;
const REPORT_FLUSH_MS = 1_000;
const MAX_LOG_BATCH = 2_000;

interface LogLine {
  seq: number;
  level: string;
  msg: string;
  simTime?: string;
  fields: LogFields;
}

const PINO_LEVELS: Record<number, string> = {
  10: 'trace',
  20: 'debug',
  30: 'info',
  40: 'warn',
  50: 'error',
  60: 'fatal',
};

function readOnlyPool(): Pool {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is not configured');
  // Every transaction is read-only: the simulator cannot write to the DB.
  return new Pool({
    connectionString,
    max: 2,
    options: '-c default_transaction_read_only=on',
  });
}

function safeName(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]+/g, '_');
}

class Session {
  runner?: SimRunner;
  logFile?: string;
  readonly lines: LogLine[] = [];
  private seq = 0;
  private pendingLogs: LogLine[] = [];
  private readonly clients = new Set<ServerResponse>();
  private lastState?: SimState;
  private reportDirty = false;

  constructor() {
    setInterval(() => this.flushLogs(), LOG_FLUSH_MS).unref();
    setInterval(() => this.flushReport(), REPORT_FLUSH_MS).unref();
  }

  /** pino destination: keeps the last N lines and streams them to the UI. */
  readonly sink = {
    write: (chunk: string): void => {
      for (const raw of chunk.split('\n')) {
        if (!raw.trim()) continue;
        try {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          const { level, msg, simTime, ...fields } = parsed;
          for (const key of ['time', 'pid', 'hostname', 'mode']) {
            delete fields[key];
          }
          const line: LogLine = {
            seq: (this.seq += 1),
            level: PINO_LEVELS[Number(level)] ?? String(level),
            msg: String(msg ?? ''),
            ...(typeof simTime === 'string' ? { simTime } : {}),
            fields: fields as LogFields,
          };
          this.lines.push(line);
          if (this.lines.length > simulatorConfig.logBufferLines) {
            this.lines.splice(
              0,
              this.lines.length - simulatorConfig.logBufferLines,
            );
          }
          this.pendingLogs.push(line);
        } catch {
          // Not JSON: ignore.
        }
      }
    },
  };

  reset(): void {
    this.lines.length = 0;
    this.pendingLogs = [];
    this.seq = 0;
    this.broadcast('reset', {});
  }

  addClient(res: ServerResponse): void {
    this.clients.add(res);
    res.on('close', () => this.clients.delete(res));
    if (this.lastState) this.send(res, 'state', this.lastState);
    if (this.runner) this.send(res, 'report', this.reportPayload());
    this.send(res, 'logs', this.lines.slice(-MAX_LOG_BATCH));
  }

  onState(state: SimState): void {
    this.lastState = state;
    this.reportDirty = true;
    this.broadcast('state', state);
    if (state.status !== 'running' && state.status !== 'starting') {
      this.flushLogs();
      this.flushReport();
    }
  }

  markReportDirty(): void {
    this.reportDirty = true;
  }

  reportPayload() {
    const report = this.runner?.report();
    return report
      ? { ...report, breaksAt: funnelBreak(report.funnel) ?? null }
      : null;
  }

  private flushLogs(): void {
    if (this.pendingLogs.length === 0) return;
    const batch = this.pendingLogs.slice(-MAX_LOG_BATCH);
    this.pendingLogs = [];
    this.broadcast('logs', batch);
  }

  private flushReport(): void {
    if (!this.reportDirty || !this.runner) return;
    this.reportDirty = false;
    this.broadcast('report', this.reportPayload());
  }

  private broadcast(event: string, data: unknown): void {
    for (const res of this.clients) this.send(res, event, data);
  }

  private send(res: ServerResponse, event: string, data: unknown): void {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }
}

interface StartRequest {
  date: string;
  symbols: string[];
  speed?: SimSpeed;
  overrides?: Record<string, unknown>;
  /** Named experiments (RULE_EXPERIMENTS), applied before the overrides. */
  experiments?: unknown[];
}

async function startRun(
  pool: Pool,
  session: Session,
  request: StartRequest,
  options: { consoleLevel: string; startPaused?: boolean },
): Promise<{ runner: SimRunner; done: Promise<unknown> }> {
  if (!Array.isArray(request.symbols) || request.symbols.length === 0) {
    throw new RuleOverrideError('Pick at least one symbol');
  }
  if (request.speed !== undefined && !SPEEDS.includes(request.speed)) {
    throw new RuleOverrideError(`Unknown speed ${String(request.speed)}`);
  }
  if (
    request.experiments !== undefined &&
    !Array.isArray(request.experiments)
  ) {
    throw new RuleOverrideError('experiments must be a list of names');
  }
  const { config, applied } = buildRunRules(
    request.experiments ?? [],
    request.overrides ?? {},
  );
  const data = await loadSimDay(pool, request.date, request.symbols);
  if (data.ticks.length === 0) {
    throw new RuleOverrideError(`No recorded ticks on ${request.date}`);
  }
  const logFile = resolve(
    simulatorConfig.logDir,
    `${request.date}_${safeName(request.symbols.join('+'))}${
      applied.length > 0 ? '_whatif' : ''
    }_${safeName(formatIst(new Date()).slice(11, 19))}.log`,
  );
  session.reset();
  session.logFile = logFile;
  const runner = new SimRunner({
    data,
    speed: request.speed ?? 'max',
    ...(applied.length > 0 ? { rulesConfig: config, whatIf: applied } : {}),
    createLogger: (clock) =>
      createAppLogger({
        level: 'debug',
        consoleLevel: options.consoleLevel,
        mode: 'replay',
        filePath: logFile,
        extraDestinations: [session.sink],
        mixin: () => ({ simTime: formatIst(clock.now()) }),
      }),
    wait: (ms) => new Promise((done) => setTimeout(done, ms)),
    yieldToHost: () => new Promise((done) => setImmediate(done)),
    onState: (state) => session.onState(state),
    onEvent: (envelope) => {
      if (envelope.type !== 'tick' && envelope.type !== 'feed.health') {
        session.markReportDirty();
      }
    },
  });
  session.runner = runner;
  if (options.startPaused) runner.pause();
  const done = runner.run();
  return { runner, done };
}

async function readJson(
  req: IncomingMessage,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function serve(): Promise<void> {
  const pool = readOnlyPool();
  const session = new Session();

  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const path = url.pathname;
      const runner = session.runner;
      try {
        if (req.method === 'GET' && path === '/sim/options') {
          return json(res, 200, {
            days: await listSimDays(pool),
            speeds: SPEEDS,
            rules: overridableRules(),
            experiments: Object.entries(RULE_EXPERIMENTS).map(([name, e]) => ({
              name,
              description: e.description,
            })),
          });
        }
        if (req.method === 'GET' && path === '/sim/state') {
          return json(res, 200, {
            state: runner?.state() ?? null,
            report: session.reportPayload(),
            logFile: session.logFile ?? null,
          });
        }
        if (req.method === 'GET' && path === '/sim/stream') {
          res.writeHead(200, {
            'content-type': 'text/event-stream',
            'cache-control': 'no-cache',
            connection: 'keep-alive',
          });
          res.write(': connected\n\n');
          session.addClient(res);
          return;
        }
        if (req.method === 'GET' && path === '/sim/log') {
          if (!session.logFile || !existsSync(session.logFile)) {
            return json(res, 404, { error: 'No log file yet' });
          }
          res.writeHead(200, {
            'content-type': 'application/x-ndjson',
            'content-disposition': `attachment; filename="${session.logFile
              .split('/')
              .pop()}"`,
          });
          createReadStream(session.logFile).pipe(res);
          return;
        }
        if (req.method === 'POST' && path === '/sim/start') {
          const status = runner?.state().status;
          if (
            status === 'running' ||
            status === 'paused' ||
            status === 'starting'
          ) {
            return json(res, 409, {
              error: 'A simulation is already running; stop it first',
            });
          }
          const body = (await readJson(req)) as unknown as StartRequest;
          await startRun(pool, session, body, { consoleLevel: 'info' });
          return json(res, 200, {
            state: session.runner?.state(),
            logFile: session.logFile,
          });
        }
        if (req.method === 'POST' && runner) {
          if (path === '/sim/pause') runner.pause();
          else if (path === '/sim/resume') runner.resume();
          else if (path === '/sim/step') runner.step();
          else if (path === '/sim/stop') runner.stop();
          else if (path === '/sim/speed') {
            const { speed } = await readJson(req);
            if (!SPEEDS.includes(speed as SimSpeed)) {
              return json(res, 400, {
                error: `Unknown speed ${String(speed)}`,
              });
            }
            runner.setSpeed(speed as SimSpeed);
          } else return json(res, 404, { error: 'Not found' });
          return json(res, 200, { state: runner.state() });
        }
        return json(res, 404, { error: 'Not found' });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return json(res, error instanceof RuleOverrideError ? 400 : 500, {
          error: message,
        });
      }
    })();
  });
  server.listen(simulatorConfig.port, '127.0.0.1', () => {
    process.stdout.write(
      `Simulator API on http://127.0.0.1:${simulatorConfig.port} (DB read-only). ` +
        `Logs in ${join(process.cwd(), simulatorConfig.logDir)}\n`,
    );
  });
}

async function headless(args: Map<string, string[]>): Promise<void> {
  const pool = readOnlyPool();
  const session = new Session();
  const overrides: Record<string, number> = {};
  for (const pair of args.get('set') ?? []) {
    const [key, value] = pair.split('=');
    overrides[key] = Number(value);
  }
  try {
    const { done } = await startRun(
      pool,
      session,
      {
        date: args.get('date')?.[0] ?? '',
        symbols: args.get('symbol') ?? [],
        speed: 'max',
        overrides,
        experiments: args.get('experiment') ?? [],
      },
      { consoleLevel: args.get('log-level')?.[0] ?? 'info' },
    );
    await done;
    const report = session.reportPayload();
    process.stdout.write(
      `\n=== Simulation report ===\n` +
        `log file: ${session.logFile}\n` +
        `funnel: ${JSON.stringify(report?.funnel)}\n` +
        `trades stop at: ${report?.breaksAt ?? 'none'}\n` +
        `skip reasons: ${JSON.stringify(report?.skipReasons, null, 1)}\n` +
        `blockers: ${JSON.stringify(report?.blockers, null, 1)}\n` +
        `near misses (${report?.nearMisses.length}):\n${report?.nearMisses
          .slice(0, 30)
          .map(
            (m) =>
              `  ${m.time} ${m.symbol} ${m.stage} ${m.ruleId}: ${m.detail}`,
          )
          .join('\n')}\n` +
        `signals: ${report?.signals.length}, approved: ${report?.funnel.riskApproved}, ` +
        `orders: ${report?.orders.length}, positions: ${report?.positions.length}, ` +
        `realized P&L: ${report?.realizedPnl}\n`,
    );
    for (const d of report?.riskDecisions ?? []) {
      process.stdout.write(
        `  risk ${d.symbol} ${d.approved ? 'APPROVED' : 'REJECTED'} qty ${
          d.quantity
        }: ${d.checks
          .filter((c) => !c.passed)
          .map((c) => `${c.id} (${c.detail})`)
          .join('; ')}\n`,
      );
    }
  } finally {
    await pool.end();
  }
}

function parseArgs(argv: string[]): Map<string, string[]> {
  const args = new Map<string, string[]>();
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith('--')) throw new Error(`Unexpected argument: ${key}`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) {
      args.set(key.slice(2), ['true']);
    } else {
      args.set(key.slice(2), [...(args.get(key.slice(2)) ?? []), value]);
      i += 1;
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
(args.has('date') ? headless(args) : serve()).catch((error: unknown) => {
  process.stderr.write(
    `simulator failed: ${
      error instanceof Error ? error.message : String(error)
    }\n`,
  );
  process.exit(2);
});
