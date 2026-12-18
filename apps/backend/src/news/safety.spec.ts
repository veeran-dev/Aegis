import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('news module boundaries (static)', () => {
  const files = readdirSync(__dirname).filter(
    (name) => name.endsWith('.ts') && !name.endsWith('.spec.ts'),
  );

  it('never imports risk, execution or broker code (news can only inform)', () => {
    const offenders = files.filter((name) =>
      /from\s+['"][^'"]*(risk-manager|execution|kiteconnect)/.test(
        readFileSync(join(__dirname, name), 'utf8'),
      ),
    );

    expect(offenders).toEqual([]);
  });

  it('never logs or exports the API key', () => {
    const offenders = files.filter((name) =>
      /(logger|console)\.[a-z]+\([^)]*apiKey/i.test(
        readFileSync(join(__dirname, name), 'utf8'),
      ),
    );

    expect(offenders).toEqual([]);
  });
});
