(() => {
  const instrument = document.getElementById('instrument');
  const timeframe = document.getElementById('timeframe');
  const connection = document.getElementById('connection');
  const dot = document.getElementById('status-dot');
  const updated = document.getElementById('updated');
  const empty = document.getElementById('empty');
  const svg = document.getElementById('chart');
  const rows = document.getElementById('rows');
  const price = document.getElementById('last-price');
  const ohlc = document.getElementById('ohlc');
  const candleState = document.getElementById('candle-state');
  const message = document.getElementById('message');
  const defaultMessage = message.textContent;
  const timeFormat = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false,
  });
  const money = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  let watchlist = null;
  let fetching = false;
  let refreshNeeded = false;
  let refreshTimer;
  let closeTimer;
  let statusTimer;
  let eventSource;
  let viewerConnected = false;

  const element = (name, attributes, text) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', name);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
    if (text !== undefined) node.textContent = text;
    return node;
  };

  function draw(candles) {
    svg.replaceChildren();
    rows.replaceChildren();
    clearTimeout(closeTimer);
    if (!candles.length) {
      svg.setAttribute('hidden', '');
      empty.hidden = false;
      empty.textContent = 'No recorded ticks for this instrument during today’s market session.';
      price.textContent = '—';
      ohlc.textContent = 'No candles yet';
      candleState.textContent = 'WAITING';
      return;
    }

    empty.hidden = true;
    svg.removeAttribute('hidden');
    const latest = candles[candles.length - 1];
    if (!latest.closed) {
      closeTimer = setTimeout(refreshCandles, Math.max(0, Date.parse(latest.end) + 1500 - Date.now()) + 100);
    }
    price.textContent = `₹${money.format(latest.close)}`;
    ohlc.textContent = `O ${money.format(latest.open)}   ·   H ${money.format(latest.high)}   ·   L ${money.format(latest.low)}   ·   C ${money.format(latest.close)}`;
    candleState.textContent = latest.closed ? 'CLOSED' : 'FORMING';

    const left = 32, right = 895, top = 22, bottom = 315, volumeTop = 350, volumeBottom = 410;
    const first = Date.parse(candles[0].start);
    const last = Date.parse(latest.start);
    const interval = timeframe.value === '5m' ? 300000 : 900000;
    const slots = Math.max(1, Math.round((last - first) / interval) + 1);
    const step = (right - left) / slots;
    const candleWidth = Math.max(2, Math.min(20, step * 0.58));
    const x = (candle) => left + step * ((Date.parse(candle.start) - first) / interval + 0.5);
    const low = Math.min(...candles.map((candle) => candle.low));
    const high = Math.max(...candles.map((candle) => candle.high));
    const padding = Math.max((high - low) * 0.12, high * 0.001, 0.01);
    const min = low - padding, max = high + padding;
    const y = (value) => bottom - ((value - min) / (max - min)) * (bottom - top);
    const maxVolume = Math.max(1, ...candles.map((candle) => candle.volume));

    for (let i = 0; i <= 4; i += 1) {
      const position = top + (bottom - top) * i / 4;
      svg.append(element('line', { x1: left, y1: position, x2: right, y2: position, stroke: '#273946', 'stroke-width': 1 }));
      svg.append(element('text', { x: right + 12, y: position + 4, fill: '#8198a5', 'font-size': 11 }, money.format(max - (max - min) * i / 4)));
    }
    svg.append(element('line', { x1: left, y1: volumeTop - 8, x2: right, y2: volumeTop - 8, stroke: '#273946' }));

    candles.forEach((candle, index) => {
      const color = candle.close >= candle.open ? '#52d9aa' : '#f27b7b';
      const cx = x(candle);
      const group = element('g', {});
      group.append(element('title', {}, `${timeFormat.format(new Date(candle.start))} IST | O ${money.format(candle.open)} H ${money.format(candle.high)} L ${money.format(candle.low)} C ${money.format(candle.close)} | Volume ${candle.volume.toLocaleString('en-IN')}${candle.volumeComplete ? '' : ' (partial)'}`));
      group.append(element('line', { x1: cx, x2: cx, y1: y(candle.high), y2: y(candle.low), stroke: color, 'stroke-width': 1.5 }));
      group.append(element('rect', { x: cx - candleWidth / 2, y: Math.min(y(candle.open), y(candle.close)), width: candleWidth, height: Math.max(1.5, Math.abs(y(candle.open) - y(candle.close))), fill: color, rx: 1 }));
      group.append(element('rect', { x: cx - candleWidth / 2, y: volumeBottom - (candle.volume / maxVolume) * (volumeBottom - volumeTop), width: candleWidth, height: (candle.volume / maxVolume) * (volumeBottom - volumeTop), fill: color, opacity: candle.volumeComplete ? 0.45 : 0.22 }));
      svg.append(group);
      if (index === 0 || index === candles.length - 1 || (index % Math.max(1, Math.ceil(candles.length / 6)) === 0 && candles.length > 2)) {
        svg.append(element('text', { x: cx, y: 440, fill: '#8198a5', 'font-size': 11, 'text-anchor': 'middle' }, timeFormat.format(new Date(candle.start))));
      }

      const tr = document.createElement('tr');
      const fields = [timeFormat.format(new Date(candle.start)), money.format(candle.open), money.format(candle.high), money.format(candle.low), money.format(candle.close), `${candle.volume.toLocaleString('en-IN')}${candle.volumeComplete ? '' : ' *'}`, candle.closed ? 'Closed' : 'Forming'];
      for (const field of fields) {
        const td = document.createElement('td');
        td.textContent = field;
        tr.append(td);
      }
      rows.prepend(tr);
    });
  }

  async function refreshCandles() {
    if (!instrument.value || !watchlist || !watchlist.includes(instrument.value)) return;
    if (fetching) {
      refreshNeeded = true;
      return;
    }
    fetching = true;
    const selectedInstrument = instrument.value;
    const selectedTimeframe = timeframe.value;
    const params = new URLSearchParams({ instrument: selectedInstrument, timeframe: selectedTimeframe });
    try {
      const response = await fetch(`/market-data/candles?${params}`, { cache: 'no-store' });
      if (!response.ok) throw new Error(`Candle request failed (HTTP ${response.status}).`);
      const candles = await response.json();
      if (selectedInstrument !== instrument.value || selectedTimeframe !== timeframe.value) return;
      draw(candles);
      updated.textContent = `Updated ${timeFormat.format(new Date())} IST`;
      message.textContent = defaultMessage;
    } catch (error) {
      if (selectedInstrument !== instrument.value || selectedTimeframe !== timeframe.value) return;
      message.textContent = `${error.message} Displayed candles may be out of date.`;
      updated.textContent = 'Update failed';
    } finally {
      fetching = false;
      if (refreshNeeded) {
        refreshNeeded = false;
        scheduleRefresh();
      }
    }
  }

  function scheduleRefresh() {
    if (!refreshTimer) {
      refreshTimer = setTimeout(() => {
        refreshTimer = undefined;
        refreshCandles();
      }, 5000);
    }
  }

  async function refreshStatus() {
    try {
      const response = await fetch('/market-data/status', { cache: 'no-store' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const status = await response.json();
      connection.textContent = !viewerConnected ? 'VIEWER · RECONNECTING' : status.live ? 'LIVE · FRESH' : `FEED · ${status.status.toUpperCase()}`;
      dot.classList.toggle('live', viewerConnected && status.live);
      if (JSON.stringify(watchlist) !== JSON.stringify(status.watchlist)) {
        const selected = instrument.value;
        watchlist = status.watchlist;
        instrument.replaceChildren();
        for (const name of watchlist) instrument.add(new Option(name, name));
        instrument.disabled = !watchlist.length;
        if (watchlist.includes(selected)) instrument.value = selected;
        if (!watchlist.length) {
          instrument.add(new Option('Login to load watchlist', ''));
          draw([]);
          empty.textContent = 'Authenticate at /kite/login to start collecting ticks.';
        } else {
          refreshCandles();
        }
      }
    } catch {
      connection.textContent = 'FEED · UNAVAILABLE';
      dot.classList.remove('live');
      message.textContent = 'Cannot reach the backend. Displayed candles may be out of date.';
    }
  }

  function connect() {
    eventSource = new EventSource('/market-data/stream');
    eventSource.onopen = () => { viewerConnected = true; refreshStatus(); refreshCandles(); };
    eventSource.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data.type === 'tick' && data.instrument === instrument.value) scheduleRefresh();
        if (data.type === 'status' || data.type === 'freshness') refreshStatus();
      } catch {
        message.textContent = 'Invalid stream message. Displayed candles may be out of date.';
      }
    };
    eventSource.onerror = () => {
      viewerConnected = false;
      connection.textContent = 'VIEWER · RECONNECTING';
      dot.classList.remove('live');
    };
  }

  instrument.addEventListener('change', refreshCandles);
  timeframe.addEventListener('change', refreshCandles);
  window.addEventListener('beforeunload', () => {
    eventSource.close();
    clearInterval(statusTimer);
    clearTimeout(refreshTimer);
    clearTimeout(closeTimer);
  });
  refreshStatus();
  connect();
  statusTimer = setInterval(refreshStatus, 10000);
})();
