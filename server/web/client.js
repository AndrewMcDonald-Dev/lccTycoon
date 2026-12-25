'use strict';
// The browser client: joins over a WebSocket, sends keys, and draws the terminal text with the map either as
// text or as 16x16 sprites. The server decides what may be seen; this only draws what it was sent.
(() => {
  const { Screen, drawCell, ROWS, COLS } = globalThis.ScrapScreen;
  const { drawTile } = globalThis.ScrapSprites;
  const MAP_W = 64, MAP_H = 24, PANEL = COLS - MAP_W, TEXT = 0;
  const $ = id => document.getElementById(id);
  const canvas = $('screen'), ctx = canvas.getContext('2d');
  const KEYS = { ArrowUp: '\x1b[A', ArrowDown: '\x1b[B', ArrowRight: '\x1b[C', ArrowLeft: '\x1b[D', Enter: '\r', Escape: '\x1b', Backspace: '\x7f', Tab: '\t' };
  let ws = null, screen = new Screen(), map = null, band = 0;   // map: tile cells (server/layer.js), or null: all text
  // Remembered choices; a browser may refuse storage.
  const recall = k => { try { return localStorage.getItem(k); } catch (_) { return null; } };
  const remember = (k, v) => { try { localStorage.setItem(k, v); } catch (_) { /* not kept */ } };
  let sprites = recall('scrap-sprites') !== 'off';
  let unit = 0, spriteView = false, queued = false, tileDirty = new Set(), why = '';

  // ---- layout and drawing ------------------------------------------------------------
  // Text: 100x31 cells of unit/2 x unit. Sprites: a 64x24 map of unit x unit tiles, the panel to its right, the
  // message lines below.
  function layout() {
    spriteView = !!map;
    const dpr = window.devicePixelRatio || 1, wide = spriteView ? MAP_W + PANEL / 2 : COLS / 2;
    unit = Math.max(8, 2 * Math.floor(Math.min((innerWidth - 16) * dpr / wide, (innerHeight - 48) * dpr / ROWS) / 2));
    canvas.width = Math.round(wide * unit);
    canvas.height = ROWS * unit;
    canvas.style.width = `${canvas.width / dpr}px`;
    canvas.style.height = `${canvas.height / dpr}px`;
    ctx.fillStyle = screen.canvasBg;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (let i = 0; i < ROWS * COLS; i++) screen.dirty.add(i);
  }

  const inMap = i => Math.floor(i / COLS) < MAP_H && i % COLS < MAP_W;

  function draw() {
    queued = false;
    if (!!map !== spriteView || !unit) layout();
    const w = unit / 2, rowsOfText = new Set();
    for (const i of screen.dirty) {
      const r = Math.floor(i / COLS), c = i % COLS;
      if (!spriteView) drawCell(ctx, screen.cells[i], c * w, r * unit, w, unit);
      else if (inMap(i)) tileDirty.add(r * MAP_W + c);
      else drawCell(ctx, screen.cells[i], r < MAP_H ? MAP_W * unit + (c - MAP_W) * w : c * w, r * unit, w, unit);
      if (spriteView && r >= MAP_H && c === COLS - 1) {   // a bar reaches the edge of the wider screen
        ctx.fillStyle = screen.cells[i].bg;
        ctx.fillRect(COLS * w, r * unit, canvas.width - COLS * w, unit);
      }
    }
    if (spriteView) {
      for (const t of tileDirty) {
        const x = t % MAP_W, y = Math.floor(t / MAP_W);
        if (map[t] === TEXT) { rowsOfText.add(y); continue; }
        if (wasText.has(t)) rowsOfText.add(y);
        drawTile(ctx, map[t], screen.cells[y * COLS + x], band, x, y, unit, screen.canvasBg);
      }
      for (const y of rowsOfText) textRow(y);
    }
    screen.dirty.clear();
    tileDirty.clear();
  }

  // Overlay text on the map (a help page, the log, the depth banner): each run of text cells is set in normal
  // spacing in the middle of the tiles it covers.
  const wasText = new Set();
  function textRow(y) {
    const w = unit / 2;
    for (let x = 0; x < MAP_W; x++) {
      const t = y * MAP_W + x;
      if (map[t] !== TEXT) { wasText.delete(t); drawTile(ctx, map[t], screen.cells[y * COLS + x], band, x, y, unit, screen.canvasBg); continue; }
      let end = x;
      while (end < MAP_W && map[y * MAP_W + end] === TEXT) wasText.add(y * MAP_W + end++);
      ctx.fillStyle = screen.canvasBg;
      ctx.fillRect(x * unit, y * unit, (end - x) * unit, unit);
      const left = x * unit + (end - x) * w / 2;
      for (let i = x; i < end; i++) drawCell(ctx, screen.cells[y * COLS + i], left + (i - x) * w, y * unit, w, unit);
      x = end - 1;
    }
  }

  const redraw = () => { if (!queued) { queued = true; requestAnimationFrame(draw); } };
  addEventListener('resize', () => { unit = 0; redraw(); });

  // ---- server --------------------------------------------------------------------------
  function onMessage(e) {
    const msg = JSON.parse(e.data);
    if (msg.o) { const n = screen.bells; screen.write(msg.o); if (screen.bells > n) ring(); }
    if ('m' in msg) {
      if (!msg.m) { map = null; wasText.clear(); }
      else {
        if (!map || msg.m.b !== band) { map = new Int32Array(MAP_W * MAP_H); band = msg.m.b; }
        const d = msg.m.d;
        for (let i = 0; i < d.length; i += 2) { map[d[i]] = d[i + 1]; tileDirty.add(d[i]); }
      }
    }
    if (msg.bye) why = msg.bye;
    redraw();
  }

  let audio = null;
  function ring() {
    try {
      audio = audio || new AudioContext();
      const o = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = 660;
      g.gain.setValueAtTime(.08, audio.currentTime);
      g.gain.exponentialRampToValueAtTime(.001, audio.currentTime + .15);
      o.connect(g).connect(audio.destination);
      o.start(); o.stop(audio.currentTime + .15);
    } catch (_) { /* no sound allowed */ }
  }

  function join(name, password) {
    why = '';
    let opened = false;
    screen = new Screen(); map = null; unit = 0;
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    ws.onopen = () => { opened = true; ws.send(JSON.stringify({ name, password, tiles: sprites })); };
    ws.onmessage = e => { if ($('game').hidden && !JSON.parse(e.data).bye) { $('join').hidden = true; $('game').hidden = false; canvas.focus(); } onMessage(e); };
    ws.onclose = () => {
      ws = null;
      $('game').hidden = true;
      $('join').hidden = false;
      $('why').textContent = why || (opened ? 'Disconnected.' : 'Could not reach the server.');
      if (/password/i.test(why)) { $('passrow').hidden = false; $('password').focus(); } else $('join').querySelector('button').focus();
    };
  }

  const send = msg => { if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg)); };

  $('join').addEventListener('submit', e => {
    e.preventDefault();
    if (ws) return;
    remember('scrap-name', $('name').value);
    join($('name').value, $('password').value);
  });
  addEventListener('keydown', e => {
    if (!ws || $('game').hidden || e.target.id === 'mode' || e.metaKey || (e.key === 'Tab' && e.shiftKey)) return;
    // AltGr (Ctrl+Alt on Windows) and the Mac's Option type characters such as [ and ]; a plain Alt is the browser's.
    const types = e.altKey && [...e.key].length === 1 && (e.ctrlKey || e.getModifierState('AltGraph') || /^Mac/.test(navigator.platform));
    if (e.altKey && !types) return;
    const k = e.ctrlKey && !types ? (e.key.toLowerCase() === 'c' && !String(getSelection()) ? '\x03' : null) : KEYS[e.key] || ([...e.key].length === 1 ? e.key : null);
    if (k === null) return;
    e.preventDefault();
    send({ k });
  });
  const label = () => { $('mode').textContent = sprites ? 'Show the map as text' : 'Show the map as sprites'; };
  $('mode').addEventListener('click', () => {
    sprites = !sprites;
    remember('scrap-sprites', sprites ? 'on' : 'off');
    label();
    send({ tiles: sprites });
    canvas.focus();
  });
  label();
  $('name').value = recall('scrap-name') || '';
})();
