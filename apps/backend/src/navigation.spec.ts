import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('static dashboard navigation', () => {
  it.each([
    ['index.html', 'Live Chart'],
    ['dashboard.html', 'Trading Analytics'],
    ['picks.html', 'Daily Picks'],
  ])('%s links all pages and marks %s as current', (file, current) => {
    const html = readFileSync(join(process.cwd(), 'public', file), 'utf8');

    expect(html).toContain('href="http://127.0.0.1:5173/"');
    expect(html).toContain('href="/chart/index.html"');
    expect(html).toContain('href="/chart/dashboard.html"');
    expect(html).toContain('href="/chart/picks.html"');
    expect(html).toContain(`aria-current="page">${current}</a>`);
  });
});
