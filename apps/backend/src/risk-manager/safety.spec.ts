import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const DIR = __dirname;

function sourceFiles(): Array<{ name: string; code: string }> {
  return readdirSync(DIR)
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.spec.ts'))
    .map((name) => ({
      name,
      // Comments may legitimately mention forbidden words; only code counts.
      code: readFileSync(join(DIR, name), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:])\/\/.*$/gm, '$1'),
    }));
}

const importsOf = (code: string): string[] =>
  [...code.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((match) => match[1]);

describe('risk manager safety rules (static)', () => {
  it('finds the module sources', () => {
    expect(sourceFiles().length).toBeGreaterThanOrEqual(8);
  });

  it('never imports an LLM client or the News module', () => {
    const banned =
      /^(openai|@anthropic-ai\/|@google\/|@langchain\/|ai$)|(^|\/)news(\/|$)(?!.*types)/;
    const offenders = sourceFiles().flatMap(({ name, code }) =>
      importsOf(code)
        .filter((path) => banned.test(path) && !path.includes('/types/'))
        .map((path) => `${name} -> ${path}`),
    );

    expect(offenders).toEqual([]);
  });

  it('never touches broker order APIs', () => {
    const offenders = sourceFiles().filter(({ code }) =>
      /\b(placeOrder|modifyOrder|cancelOrder)\b|kiteconnect/.test(code),
    );

    expect(offenders.map((f) => f.name)).toEqual([]);
  });

  it('has no override, force or bypass switch in its code', () => {
    const offenders = sourceFiles().filter(({ code }) =>
      /\b(force|bypass|override|skipRisk|disableRisk|ignoreRisk)\w*/i.test(
        code,
      ),
    );

    expect(offenders.map((f) => f.name)).toEqual([]);
  });

  it('exposes no way to switch the kill switch off', () => {
    const { code } = sourceFiles().find((f) => f.name === 'killSwitch.ts') ?? {
      code: '',
    };

    expect(code).not.toMatch(/\b(reset|clear|untrip|disable|release)\w*\s*\(/i);
  });
});
