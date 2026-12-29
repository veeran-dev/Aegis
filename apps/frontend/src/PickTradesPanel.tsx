import { useEffect, useState } from 'react';
import { getPickTrades, type PickTrade, type PickTrades } from './api';
import { dateTime, price } from './format';

const REFRESH_MS = 3_000;
const EXITS: Record<string, string> = {
  TARGET: 'Target reached', STOP: 'Stopped out', TIME: 'Closed on time',
  KILL_SWITCH: 'Closed by kill switch', NEWS: 'Closed on news', NOT_WATCHED: 'Ended while Aegis was off',
};
const STATUS = { WAITING: 'Waiting to enter', OPEN: 'Open', SKIPPED: 'Not entered' };

const statusOf = (t: PickTrade) => t.status === 'CLOSED' ? EXITS[t.exitReason ?? ''] ?? 'Closed' : STATUS[t.status];
const tone = (value: number | undefined) => value === undefined || value === 0 ? '' : value > 0 ? 'positive' : 'negative';

const NEWS_SHOWN = 3;
const feeling = (sentiment: number) => sentiment > 0 ? 'good' : sentiment < 0 ? 'bad' : 'neutral';

/** The newest news of a pick, and what the news rule would have done while it is off. */
function PickNews({ trade }: { trade: PickTrade }) {
  const rule = trade.exitReason === 'NEWS' ? undefined : trade.newsRule;
  return <>
    {(trade.news ?? []).slice(-NEWS_SHOWN).reverse().map((n) => <small key={n.id} className={`pick-note ${n.against ? 'negative' : ''}`}>
      News {dateTime(n.at)}, {n.impact.toLowerCase()} impact, {feeling(n.sentiment)} for the company{n.against && ', against this trade'}: {n.summary}
    </small>)}
    {rule && trade.status !== 'SKIPPED' && <small className="pick-note">{rule.price === undefined
      ? 'The news rule (off) would not have entered.'
      : `The news rule (off) would have closed at ${price(rule.price)} on ${dateTime(rule.at)}: ${price(rule.netPnl)} after charges.`}</small>}
  </>;
}

const newsLine = (data: PickTrades) => data.newsProblem
  ?? (!data.newsRead ? 'News is not read: ANTHROPIC_API_KEY is not set.'
    : data.newsExit ? 'Strong news against a trade closes it.' : 'News is shown only; closing on news is off (PICKS_NEWS_EXIT).');

/** The chosen daily picks as paper trades, apart from the intraday system's own trades. */
export function PickTradesTable({ data }: { data: PickTrades }) {
  if (!data.enabled) {
    return <p className="table-empty">Off. Set PICKS_TRADING=on in apps/backend/.env and restart Aegis to follow and paper trade the chosen picks.</p>;
  }
  if (data.trades.length === 0) return <p className="table-empty">No chosen picks for today. Run "npm run picks" the evening before.</p>;
  const total = data.trades.reduce((sum, t) => sum + (t.netPnl ?? 0), 0);
  return <>
    <div className="table-scroll"><table>
      <thead><tr><th>STOCK</th><th>TYPE</th><th>STATUS</th><th>QTY</th><th>ENTRY</th><th>NOW / EXIT</th><th>TARGET</th><th>STOP</th><th>RESULT AFTER CHARGES</th></tr></thead>
      <tbody>{data.trades.map((t) => <tr key={`${t.tradeDate}-${t.symbol}`}>
        <td className="strong">{t.symbol}</td>
        <td>{t.side === 'BUY' ? 'Buy' : 'Short'}, {t.kind === 'SWING' ? `swing since ${t.tradeDate}` : 'intraday'}</td>
        <td>{statusOf(t)}{t.note && <small className="pick-note">{t.note}</small>}<PickNews trade={t} /></td>
        <td>{t.quantity ?? t.plannedQuantity}</td><td>{price(t.entryPrice)}</td><td>{price(t.exitPrice ?? t.lastPrice)}</td>
        <td>{price(t.targetPrice)}</td><td>{price(t.stopPrice)}</td><td className={tone(t.netPnl)}>{price(t.netPnl)}</td>
      </tr>)}</tbody>
    </table></div>
    <p className="tape-disclaimer">Paper only, with their own money and record. Together: <strong className={tone(total)}>{price(total)}</strong> after charges. {newsLine(data)}</p>
  </>;
}

export function PickTradesPanel() {
  const [data, setData] = useState<PickTrades | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => {
      getPickTrades(controller.signal)
        .then((value) => { setData(value); setFailed(false); })
        .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    };
    refresh();
    const timer = window.setInterval(refresh, REFRESH_MS);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, []);
  return <section className="panel tape pick-trades" aria-labelledby="pick-trades-title">
    <div className="panel-heading"><div><div className="eyebrow">DAILY PICKS <span className="muted">/ PAPER TRADES</span></div><h2 id="pick-trades-title">Chosen picks</h2></div></div>
    {failed && <p className="inline-warning">Could not refresh; the values may be old.</p>}
    {data ? <PickTradesTable data={data} /> : !failed && <p className="table-empty">Loading…</p>}
  </section>;
}
