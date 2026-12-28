import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from './App';

describe('dashboard navigation', () => {
  it('links to both backend pages and marks Market Desk as current', () => {
    const markup = renderToStaticMarkup(createElement(App));

    expect(markup).toContain('href="/" aria-current="page">Market Desk</a>');
    expect(markup).toContain('href="http://127.0.0.1:3000/chart/index.html">Live Chart</a>');
    expect(markup).toContain('href="http://127.0.0.1:3000/chart/dashboard.html">Trading Analytics</a>');
    expect(markup).toContain('href="http://127.0.0.1:3000/chart/picks.html">Daily Picks</a>');
  });
});
