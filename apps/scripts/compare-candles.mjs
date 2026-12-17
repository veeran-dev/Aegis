#!/usr/bin/env node
// Compare locally built candles with Kite historical candles for today (IST).
// The local endpoint only serves today; candles still forming are skipped.
// The backend fetches Kite's candles itself, so no Kite credentials are needed:
// log in at /kite/login first (needs the Kite historical data subscription).
//
//   node compare-candles.mjs NSE:TCS [volumeTolerancePct=1]
//
// Exit code: 0 = all match, 1 = differences found, 2 = could not compare.
const [instrument, volTolArg = '1'] = process.argv.slice(2);
const LOCAL = process.env.LOCAL_BASE ?? 'http://127.0.0.1:3000';
const volTol = Number(volTolArg);
const PRICE_EPS = 0.001;
const IST_MS = 5.5 * 3600_000;

const fail = (m) => { console.error(m); process.exit(2); };
if (!instrument || !(volTol >= 0)) fail('Usage: node compare-candles.mjs NSE:TCS [volumeTolerancePct]');

const day = new Date(Date.now() + IST_MS).toISOString().slice(0, 10);
const hhmm = (ms) => new Date(ms + IST_MS).toISOString().slice(11, 16);

async function getJson(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${new URL(url).pathname} returned ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

async function compare(tf, minutes) {
  const query = new URLSearchParams({ instrument, timeframe: tf });
  const [local, kite] = await Promise.all([
    getJson(`${LOCAL}/market-data/candles?${query}`),
    getJson(`${LOCAL}/market-data/reference-candles?${query}`),
  ]);
  const L = new Map(local.map((c) => [Date.parse(c.start), c]));
  const K = new Map(kite.map(({ start, ...ohlcv }) => [Date.parse(start), ohlcv]));
  if (!K.size) throw new Error('Kite returned no candles (holiday, wrong token, or too early).');

  const n = { total: 0, ok: 0, open: 0, high: 0, low: 0, close: 0, volume: 0, missingLocal: 0, missingKite: 0, skipped: 0 };
  console.log(`\n${instrument} ${tf} ${day} (local - Kite)`);
  for (const t of [...new Set([...L.keys(), ...K.keys()])].sort((a, b) => a - b)) {
    if (t + minutes * 60_000 > Date.now()) { n.skipped++; continue; } // still forming
    n.total++;
    const l = L.get(t), k = K.get(t), notes = [];
    if (!l) { n.missingLocal++; console.log(`${hhmm(t)}  MISSING locally (Kite volume ${k.volume})`); continue; }
    if (!k) { n.missingKite++; console.log(`${hhmm(t)}  MISSING in Kite (local ticks ${l.tickCount})`); continue; }
    for (const f of ['open', 'high', 'low', 'close']) {
      const d = Number(l[f]) - k[f];
      if (Math.abs(d) > PRICE_EPS) { n[f]++; notes.push(`${f} ${l[f]} vs ${k[f]} (${d > 0 ? '+' : ''}${d.toFixed(2)})`); }
    }
    const lv = Number(l.volume ?? 0), pct = k.volume ? ((lv - k.volume) / k.volume) * 100 : lv ? Infinity : 0;
    if (Math.abs(pct) > volTol) { n.volume++; notes.push(`volume ${lv} vs ${k.volume} (${pct.toFixed(2)}%)`); }
    if (!notes.length) n.ok++;
    else console.log(`${hhmm(t)}  ${notes.join('; ')}${l.volumeComplete ? '' : '  [volumeComplete=false]'}`);
  }
  console.log(`Matched ${n.ok}/${n.total}. Mismatches: open ${n.open}, high ${n.high}, low ${n.low}, close ${n.close}, volume ${n.volume}; missing local ${n.missingLocal}, missing Kite ${n.missingKite}; still forming ${n.skipped}.`);
  return n.total > 0 && n.ok === n.total;
}

try {
  const a = await compare('5m', 5);
  const b = await compare('15m', 15);
  process.exitCode = a && b ? 0 : 1;
} catch (e) { fail(`Could not compare: ${e.message}`); }
