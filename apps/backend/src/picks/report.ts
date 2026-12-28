import type { Pick, PicksRun } from './types';

const rupees = (value: number): string =>
  `${value < 0 ? '-' : ''}₹${Math.round(Math.abs(value)).toLocaleString(
    'en-IN',
  )}`;
const pct = (value: number, digits = 2): string =>
  `${value > 0 ? '+' : ''}${value.toFixed(digits)}%`;

function table(rows: string[][]): string {
  const widths = rows[0].map((_, i) =>
    Math.max(...rows.map((r) => r[i].length)),
  );
  return rows
    .map((r) =>
      r
        .map((c, i) => (i < 5 ? c.padEnd(widths[i]) : c.padStart(widths[i])))
        .join('  ')
        .trimEnd(),
    )
    .join('\n');
}

function details(p: Pick): string {
  const lines = [`${p.place}. ${p.symbol} (${p.company})`, `   ${p.reason}`];
  if (p.choiceReason) lines.push(`   Not chosen: ${p.choiceReason}`);
  for (const n of p.news) lines.push(`   News: ${n.subject}`);
  if (p.fundamentals) {
    lines.push(
      `   Fundamentals: ${
        p.fundamentals.score === null
          ? p.fundamentals.note
          : `${p.fundamentals.score} of 100`
      }${p.fundamentals.asOf ? ` (checked ${p.fundamentals.asOf})` : ''}`,
    );
  }
  if (p.ai) {
    lines.push(
      `   AI: ${p.ai.verdict}, target ${p.ai.targetPrice}. ${p.ai.reason} Risk: ${p.ai.risk}`,
    );
  }
  return lines.join('\n');
}

export function formatRun(run: PicksRun): string {
  const { market } = run;
  const rows = [
    [
      '#',
      'stock',
      'type',
      'side',
      'choice',
      'price',
      'likely',
      'target',
      'stop',
      'reached',
      'qty',
      'at likely',
      'at target',
      'at stop',
    ],
    ...run.picks.map((p) => [
      String(p.place),
      p.symbol,
      p.kind,
      p.side,
      p.choice,
      p.close.toFixed(2),
      p.likelyPrice.toFixed(2),
      p.targetPrice.toFixed(2),
      p.stopPrice.toFixed(2),
      `${Math.round(p.record.targetRate * 100)}%`,
      String(p.quantity),
      rupees(p.profitAtLikely),
      rupees(p.profitAtTarget),
      rupees(-p.lossAtStop),
    ]),
  ];
  const records = run.models.map(
    ({ kind, record: r }) =>
      `${kind}: ${
        r.count
      } similar past picks. Target reached first in ${Math.round(
        r.targetRate * 100,
      )}%, stop in ${Math.round(r.stopRate * 100)}%, average ${pct(
        r.meanNetPct,
      )} after costs`,
  );
  return [
    `Picks for ${run.tradeDate}, from prices up to ${run.signalDate}`,
    `Market ${market.regime}: Nifty ETF ${pct(
      market.aboveAveragePct,
      1,
    )} against its 100-day average, ${pct(
      market.move5Pct,
      1,
    )} in 5 days, ${Math.round(market.breadthPct)}% of ${
      run.poolSize
    } stocks above their 50-day average`,
    '',
    table(rows),
    '',
    'likely   price that about half of similar picks touched',
    'reached  how often similar picks hit the target before the stop',
    'at ...   rupees after charges and slippage',
    '',
    ...records,
    '',
    ...run.picks.map(details),
    ...(run.notes.length ? ['', ...run.notes] : []),
  ].join('\n');
}
