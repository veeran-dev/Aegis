import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const DIR = __dirname;
const GATEWAY_ONLY = ['placeOrder', 'modifyOrder', 'cancelOrder'];

const sources = (): Array<{ name: string; code: string }> =>
  readdirSync(DIR)
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.spec.ts'))
    .map((name) => ({
      name,
      code: readFileSync(join(DIR, name), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:])\/\/.*$/gm, '$1'),
    }));

const importsOf = (code: string): string[] =>
  [...code.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((match) => match[1]);

describe('execution safety rules (static)', () => {
  it('finds the module sources', () => {
    expect(sources().length).toBeGreaterThanOrEqual(7);
  });

  it('never imports an LLM client or the News module', () => {
    const banned =
      /^(openai|@anthropic-ai\/|@google\/|@langchain\/|ai$)|(^|\/)news(\/|$)(?!.*types)/;
    const offenders = sources().flatMap(({ name, code }) =>
      importsOf(code)
        .filter((path) => banned.test(path) && !path.includes('/types/'))
        .map((path) => `${name} -> ${path}`),
    );

    expect(offenders).toEqual([]);
  });

  it('only the gateway and the brokers call broker order methods', () => {
    const allowed = new Set(['orderGateway.ts', 'paperBroker.ts', 'broker.ts']);
    const offenders = sources()
      .filter(({ name }) => !allowed.has(name))
      .filter(({ code }) =>
        GATEWAY_ONLY.some((method) =>
          new RegExp(`\\.${method}\\(`).test(code.replace(/gateway\.\w+/g, '')),
        ),
      );

    expect(offenders.map((f) => f.name)).toEqual([]);
  });

  it('has no switch that skips risk or the protective stop', () => {
    const offenders = sources().filter(({ code }) =>
      /\b(bypass|skipRisk|skipStop|disableStop|noStop|ignoreRisk)\w*/i.test(
        code,
      ),
    );

    expect(offenders.map((f) => f.name)).toEqual([]);
  });
});
