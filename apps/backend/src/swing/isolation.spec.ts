import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { loadSwingEnv, loadTradingEnv } from '../config/env';

const SRC = resolve(__dirname, '..');
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? files(join(dir, e.name))
      : e.name.endsWith('.ts')
      ? [join(dir, e.name)]
      : [],
  );
/** Paths under src that a file imports. */
const imports = (file: string): string[] =>
  [...readFileSync(file, 'utf8').matchAll(/from '(\.[^']+)'/g)].map((m) =>
    relative(SRC, resolve(file, '..', m[1])),
  );
const isSwing = (path: string) => /^(swing\/|config\/swing)/.test(path);
/** Daily picks and their paper trades: separate readers of the same prices. */
const isPicks = (path: string) => /^(picks|pick-trades)\//.test(path);
const all = files(SRC).map((f) => relative(SRC, f));

describe('swing and intraday stay apart', () => {
  it('swing uses only shared helpers: no broker, Kite, risk manager or bus', () => {
    const allowed =
      /^(swing\/|config\/(swing|swingRisk|deepFreeze|env)$|clock\/|shared\/(describeError|rss)$|reference-data\/surveillance$)/;
    const used = all
      .filter((f) => f.startsWith('swing/') && !f.endsWith('.spec.ts'))
      .flatMap((f) => imports(join(SRC, f)));
    expect(used.length).toBeGreaterThan(0);
    expect(used.filter((path) => !allowed.test(path))).toEqual([]);
  });

  it('no intraday file uses swing', () => {
    const users = all.filter(
      (f) => !isSwing(f) && !isPicks(f) && imports(join(SRC, f)).some(isSwing),
    );
    expect(users).toEqual([]);
  });

  it('its tables are its own, on both sides', () => {
    const sql = readFileSync(join(SRC, '../migrations/012_swing.sql'), 'utf8');
    const touched = [
      ...sql.matchAll(/(?:TABLE IF NOT EXISTS|REFERENCES) (\w+)/g),
    ];
    expect(touched.length).toBeGreaterThan(5);
    expect(touched.filter(([, name]) => !name.startsWith('swing_'))).toEqual(
      [],
    );
    const store = readFileSync(join(SRC, 'swing/pgStore.ts'), 'utf8');
    const tables = [...store.matchAll(/(?:FROM|INTO|UPDATE) ([a-z]\w+)/g)]
      .map((m) => m[1])
      .filter((name) => name !== 'unnest');
    expect(tables.every((name) => name.startsWith('swing_'))).toBe(true);
    const others = all.filter(
      (f) =>
        !isSwing(f) &&
        !f.endsWith('.spec.ts') &&
        /\bswing_(sessions|prices|actions|lists|days|trades)\b/.test(
          readFileSync(join(SRC, f), 'utf8'),
        ),
    );
    expect(others).toEqual([]);
  });

  it('SWING_MODE is off by default and changes nothing for intraday', () => {
    const env = { DATABASE_URL: 'postgres://localhost/aegis' };
    expect(loadSwingEnv(env).enabled).toBe(false);
    expect(loadSwingEnv({ ...env, SWING_MODE: 'on' }).enabled).toBe(true);
    expect(() => loadSwingEnv({ ...env, SWING_MODE: 'yes' })).toThrow(
      'SWING_MODE',
    );
    expect(loadTradingEnv({ ...env, SWING_MODE: 'on' })).toEqual(
      loadTradingEnv(env),
    );
  });
});
