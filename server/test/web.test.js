'use strict';
// The browser client's server side: files, WebSocket rules, joining the room, and what the map tiles may say.
const test = require('node:test');
const assert = require('node:assert');
const net = require('net');
const WebSocket = require('ws');
const { startServer, buildGame, newKeyPair } = require('../server');
const { RaceGame, GAME } = require('../vm');
const { tileLayer, layerDiff, OVER, TEXT, DARK } = require('../layer');
const T = require('../text');
require('../web/screen.js');           // the browser's scripts, as the page loads them
require('../web/sprites.js');
const { Screen, ROWS, COLS } = globalThis.ScrapScreen, { ROBOTS, PARTS, BY_KIND, THINGS } = globalThis.ScrapSprites;

const game = buildGame(), D = game.defines;
const hostKey = newKeyPair().private;
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await wait(10); }
  throw new Error('timed out waiting for condition');
}
const start = (opts = {}) => startServer({ build: game, hostKey, host: '127.0.0.1', port: 0, httpPort: 0, countdownMs: 60, seed: () => 1234, ...opts });

// A browser: the page's own Screen, and the tiles it was sent.
function browser(s, hello = {}, opts = {}) {
  const at = `127.0.0.1:${s.webPort}`;
  const ws = new WebSocket(`ws://${at}${opts.path || '/ws'}`, { origin: opts.origin === undefined ? `http://${at}` : opts.origin });
  const b = { ws, screen: new Screen(), map: null, bye: null, closed: false, status: 0, layers: 0, key: k => ws.send(JSON.stringify({ k })), send: m => ws.send(typeof m === 'string' ? m : JSON.stringify(m)) };
  ws.on('open', () => { if (hello) b.send({ name: 'Web', tiles: true, ...hello }); });
  ws.on('unexpected-response', (_, res) => { b.status = res.statusCode; b.closed = true; res.resume(); });
  ws.on('error', () => {});
  ws.on('close', () => { b.closed = true; });
  ws.on('message', data => {
    const m = JSON.parse(data);
    if (m.o) b.screen.write(m.o);
    if ('m' in m) {
      if (!m.m) b.map = null;
      else {
        b.layers++;
        if (!b.map || b.map.band !== m.m.b) b.map = { band: m.m.b, cells: new Int32Array(D.MAP_W * D.MAP_H).fill(-1) };
        for (let i = 0; i < m.m.d.length; i += 2) b.map.cells[m.m.d[i]] = m.m.d[i + 1];
      }
    }
    if (m.bye) b.bye = m.bye;
  });
  return b;
}
const shows = (b, s) => until(() => b.screen.text().includes(s));

test('the web server gives out its own files only, with headers that keep the page to itself', async () => {
  const s = await start({ password: 'hunter2' });
  try {
    const get = (p, o) => fetch(`http://127.0.0.1:${s.webPort}${p}`, o);
    for (const [p, type] of [['/', 'text/html'], ['/client.js', 'text/javascript'], ['/screen.js', 'text/javascript'], ['/sprites.js', 'text/javascript'], ['/style.css', 'text/css']]) {
      const r = await get(p), body = await r.text();
      assert.strictEqual(r.status, 200, p);
      assert.ok(r.headers.get('content-type').startsWith(type), p);
      assert.match(r.headers.get('content-security-policy'), /default-src 'none'.*frame-ancestors 'none'/);
      assert.strictEqual(r.headers.get('x-content-type-options'), 'nosniff');
      assert.ok(body.length > 100 && !body.includes('hunter2'));
    }
    for (const p of ['/server.js', '/web/client.js', '/data/host_key', '/ws', '/__proto__', '/%2e%2e/server.js']) assert.strictEqual((await get(p)).status, 404, p);
    assert.strictEqual((await get('/', { method: 'POST', body: 'x' })).status, 405);
    const raw = await new Promise(resolve => { const c = net.connect(s.webPort, '127.0.0.1', () => c.write('GET /../server.js HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n')); let t = ''; c.on('data', d => { t += d; }); c.on('close', () => resolve(t)); });
    assert.match(raw, /^HTTP\/1.1 404/);
  } finally { s.close(); }
  const off = await startServer({ build: game, hostKey, host: '127.0.0.1', port: 0 });
  assert.strictEqual(off.webPort, null, 'no web server unless asked for');
  off.close();
});

test('only the server\'s own page may connect; wrong passwords, full rooms and junk are turned away', async () => {
  const s = await start({ password: 'hunter2', maxPlayers: 2 });
  try {
    for (const [opts, status] of [[{ origin: 'http://evil.example' }, 403], [{ origin: null }, 403], [{ origin: 'null' }, 403], [{ path: '/' }, 404], [{ path: '/ws/x' }, 404]]) {
      const b = browser(s, null, opts);
      await until(() => b.closed);
      assert.strictEqual(b.status, status, JSON.stringify(opts));
    }
    for (const hello of [{}, { password: 'nope' }, { password: 7 }, { password: ['hunter2', 'x'] }]) {
      const b = browser(s, hello);
      await until(() => b.closed);
      assert.strictEqual(b.bye, hello.password ? T.badPassword : T.needPassword, JSON.stringify(hello));
    }
    for (const junk of ['not json', '[', 'null', '7', '"hi"', 'x'.repeat(5000), Buffer.from('{"name":"b"}')]) {
      const b = browser(s, null);
      await until(() => b.ws.readyState === WebSocket.OPEN);
      b.ws.send(junk);
      await until(() => b.closed);
    }
    assert.strictEqual(s.room.members.length, 0);
    const [a, b] = [browser(s, { password: 'hunter2', name: 'Ann' }), browser(s, { password: 'hunter2', name: 'Ann' })];
    await until(() => s.room.members.length === 2);
    assert.deepStrictEqual(s.room.members.map(m => m.name).sort(), ['Ann', 'Ann2']);
    assert.ok(s.room.members.every(m => m.fp === null), 'browser players are guests');
    const c = browser(s, { password: 'hunter2' });
    await until(() => c.closed);
    assert.strictEqual(c.bye, T.webFull);
    a.send('x'.repeat(5000));                           // too big: closed, and the seat is free again
    await until(() => a.closed && s.room.members.length === 1);
    b.send({ name: 'Bob', password: 'x', k: 7, tiles: 'yes' });     // known fields of the wrong type do nothing
    b.key('q');
    await until(() => b.closed && s.room.members.length === 0);
    assert.strictEqual(b.bye, T.bye.trim());
  } finally { s.close(); }
});

test('refused connections let go at once, even when the other side never closes', async () => {
  const s = await start({ maxPlayers: 1 });                     // 16 WebSockets, 64 connections in all
  const socks = [];
  try {
    for (let i = 0; i < 64; i++) await new Promise(resolve => {
      const c = net.connect({ port: s.webPort, host: '127.0.0.1', allowHalfOpen: true }, () => c.write(`GET ${i % 2 ? '/nope' : '/ws'} HTTP/1.1\r\nHost: x\r\nOrigin: http://evil\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==\r\n\r\n`));
      c.on('error', () => {}); c.once('data', resolve); c.once('close', resolve);
      socks.push(c);
    });
    await wait(50);
    assert.strictEqual((await fetch(`http://127.0.0.1:${s.webPort}/`)).status, 200);
  } finally { for (const c of socks) c.destroy(); s.close(); }
});

test('with a spectate delay, a browser that turns up mid-race gets the delayed frames as tiles at once', async () => {
  const s = await start({ spectateDelayMs: 600 });
  try {
    const r = s.room.join({ name: 'Ssh', rows: 31, cols: 100, colorMode: 'truecolor', write() {}, close() {} });
    s.room.input(r, Buffer.from('\r'));
    await until(() => r.shown);
    const b = browser(s);
    await shows(b, 'Web');
    b.key('s');
    await until(() => b.layers || b.screen.text().includes('SCRAPCORE  Depth 10'), 3000);
    await wait(60);
    assert.ok(b.map, 'tiles with the first frame, not one delay later');
  } finally { s.close(); }
});

test('a browser that stops reading is dropped, not buffered without end', async () => {
  const s = await start();
  try {
    const b = browser(s, { name: 'Slow' });
    await shows(b, 'Slow');
    const m = s.room.members[0];
    b.ws._socket.pause();
    for (let i = 0; i < 400 && s.room.members.length; i++) { m.conn.write('x'.repeat(65536)); await wait(1); }
    await until(() => s.room.members.length === 0);
  } finally { s.close(); }
});

test('browser and plain racers share the lobby and the race; tiles come and go with the map', async () => {
  const s = await start();
  try {
    const b = browser(s, { name: 'Web' });
    await shows(b, 'Web');
    const out = [], plain = s.room.join({ name: 'Ssh', rows: 31, cols: 100, colorMode: 'truecolor', write: x => out.push(x), close() {} });
    await shows(b, 'Ssh');
    assert.strictEqual(b.map, null, 'no map in the lobby');
    b.key('\r'); s.room.input(plain, Buffer.from('\r'));
    const m = await until(() => s.room.members[0].game && s.room.members[0]);
    b.key('\r');
    await until(() => b.map);
    assert.strictEqual(m.game.opts.seed, plain.game.opts.seed, 'one race, one seed');
    const player = () => b.map && b.map.cells.findIndex(v => ((v >> 7) & 7) === OVER.PLAYER);
    const at = player();
    assert.strictEqual(at, (m.game.peek('st_py') << D.MAP_SHIFT) | m.game.peek('st_px'));
    b.key('o');
    await until(() => player() >= 0 && player() !== at);
    // Every tile message together is the layer the server last sent, and the text screen is a terminal's.
    await until(() => m.layer.cells.every((v, i) => v === b.map.cells[i]));
    assert.ok(b.screen.text().includes('SCRAPCORE  Depth 10'));
    // Text mode: no tiles until they are wanted again, and then all of them.
    b.send({ tiles: false }); b.key('.');
    await until(() => b.map === null);
    const n = b.layers;
    b.key('.'); await wait(150);
    assert.strictEqual(b.layers, n);
    b.send({ tiles: true }); b.key('.');
    await until(() => b.map && b.map.cells.every(v => v !== -1));
    // Giving up: no map on the way back to the lobby.
    b.key('\x03');
    await until(() => b.map === null && !m.game);
    // Spectating the other racer shows that racer's tiles.
    s.room.input(plain, Buffer.from('\r'));
    await until(() => plain.game.peek('st_game_state') === GAME.PLAY);
    b.key('s');
    await until(() => m.watch === plain && b.map);
    assert.strictEqual(player(), (plain.game.peek('st_py') << D.MAP_SHIFT) | plain.game.peek('st_px'));
    b.key('b');
    await until(() => !m.watch && b.map === null);
    // A saved run plays back with tiles too, and switching works while it is paused.
    s.room.input(plain, Buffer.from('\x03'));
    await until(() => !s.room.race && s.room.replays.list.length === 2);
    for (let i = 0; i < 6 && m.view !== 'replays'; i++) { b.key('\t'); await wait(40); }
    b.key('1');
    await until(() => m.show && b.map);
    b.key(' ');
    await until(() => m.show.paused);
    b.send({ tiles: false });
    await until(() => b.map === null);
    b.send({ tiles: true });
    await until(() => b.map && b.map.cells.every(v => v !== -1));
    b.key('b');
    await until(() => !m.show && b.map === null);
  } finally { s.close(); }
});

// A racer VM stopped inside a present in map play.
async function solo(seed = 1234) {
  let stopped = false;
  const g = new RaceGame({ build: game, seed, race: true, rows: 31, cols: 100, onOutput() {}, onExit() {},
    onPresent() { if (!stopped && g.peek('st_game_state') === GAME.PLAY && g.peek('st_mode') === D.MODE_MAP) { stopped = true; g.stop(); } } });
  g.start();
  await until(() => stopped);
  return g;
}

test('tiles say no more than the text frame: nothing about unseen tiles, unseen robots or hidden kinds', async () => {
  const g = await solo(), addr = g.lastBlockAddr, S = g.sym, cols = g.mem[addr];
  g.poke('st_banner', 0);
  const base = tileLayer(g, g.mem, addr);
  const fov = i => g.mem[S.st_fov + i] & 3, shown = i => g.mem[addr + 4 + (D.VIEW_ROW + (i >> D.MAP_SHIFT)) * cols + D.VIEW_COL + (i & (D.MAP_W - 1))];
  let dark = 0, lit = 0;
  base.cells.forEach((v, i) => {
    if (!fov(i)) { dark++; if ((v & 63) !== TEXT && !((v >> 7) & 7)) assert.strictEqual(v, DARK, `tile ${i}`); }
    else if (v & 64) lit++;
  });
  assert.ok(dark > 500 && lit > 5);
  // Everything the player does not see can change without the layer changing.
  const robot = S.st_enemies + 5 * D.ENEMY_SIZE;
  const hidden = base.cells.findIndex((v, i) => v === DARK && i > 200);
  g.mem[robot + D.E_TYPE] = 4; g.mem[robot + D.E_X] = hidden & (D.MAP_W - 1); g.mem[robot + D.E_Y] = hidden >> D.MAP_SHIFT;
  for (let i = 0; i < D.MAP_W * D.MAP_H; i++) if (!fov(i)) g.mem[S.st_rmap + i] = i % 40;
  assert.deepStrictEqual(tileLayer(g, g.mem, addr), base);
  // A robot on a tile in sight that the frame does not draw (a cloaked or later one) is not told either.
  const floor = base.cells.findIndex((v, i) => v & 64 && !((v >> 7) & 7) && (shown(i) & 0xFF) === 250);
  g.mem[robot + D.E_X] = floor & (D.MAP_W - 1); g.mem[robot + D.E_Y] = floor >> D.MAP_SHIFT;
  assert.strictEqual(tileLayer(g, g.mem, addr).cells[floor], base.cells[floor]);
  // Two kinds that the text draws alike have one number.
  const first = new Map();
  for (const [f, band] of [[1, 'ren_tbl_slag'], [3, 'ren_tbl_slag'], [2, 'ren_tbl_slag']]) {
    first.clear();
    for (let k = 0; k <= D.RK_LAST; k++) {
      g.mem[S.st_rmap + floor] = k; g.mem[S.st_fov + floor] = f;
      const word = g.mem[S[band] + f * D.RK_COUNT + k], tile = tileLayer(g, g.mem, addr).cells[floor] & 63;
      if (first.has(word)) assert.strictEqual(tile, first.get(word), `kind ${k}, fov ${f}`); else first.set(word, tile);
    }
  }
});

test('a robot, its marks and the cursor are told once the frame draws them; menus are text; end screens have no map', async () => {
  const g = await solo(), addr = g.lastBlockAddr, S = g.sym, cols = g.mem[addr];
  g.poke('st_banner', 0);
  const base = tileLayer(g, g.mem, addr), i = base.cells.findIndex((v, k) => v & 64 && !((v >> 7) & 7) && k !== ((g.peek('st_py') << D.MAP_SHIFT) | g.peek('st_px')));
  const x = i & (D.MAP_W - 1), y = i >> D.MAP_SHIFT, at = addr + 4 + (D.VIEW_ROW + y) * cols + D.VIEW_COL + x, e = S.st_enemies + 5 * D.ENEMY_SIZE;
  g.mem[S.st_fov + i] |= D.FOV_VISIBLE;
  g.mem[e + D.E_TYPE] = 9; g.mem[e + D.E_X] = x; g.mem[e + D.E_Y] = y; g.mem[e + D.E_FLAGS] = D.EF_ELITE | D.EF_ARMED;
  g.mem[at] = g.mem[S.act_types + 8 * 16 + 1] | D.BG_GREEN;
  let v = tileLayer(g, g.mem, addr).cells[i];
  assert.deepStrictEqual([(v >> 7) & 7, (v >> 10) & 15, v >> 14 & 1, v >> 15 & 1, v >> 16 & 1, v >> 17 & 1, v >> 18 & 1], [OVER.ROBOT, 9, 1, 0, 0, 1, 0]);
  const bits = bg => { g.mem[at] = (g.mem[at] & 0xFFF) | bg; const c = tileLayer(g, g.mem, addr).cells[i]; return [c >> 14 & 1, c >> 15 & 1, c >> 16 & 1]; };
  g.mem[e + D.E_FLAGS] |= D.EF_STUNNED;
  assert.deepStrictEqual([bits(D.A_ELITE_BG), bits(D.A_STUN_BG), bits(D.A_ARMED_BG), bits(D.A_TARGET_BG), bits(0)], [[1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, 0], [0, 0, 0]], 'a mark is told while the frame shows it');
  g.poke('st_mode', D.MODE_TARGET); g.poke('st_target', 5);
  assert.strictEqual(tileLayer(g, g.mem, addr).cells[i] >> 18 & 1, 1);
  g.poke('st_target', 0xFFFF);
  assert.strictEqual(tileLayer(g, g.mem, addr).cells.some(c => c >> 18 & 1), false);
  g.poke('st_mode', D.MODE_LOOK); g.poke('st_look_x', 3); g.poke('st_look_y', 20);
  assert.deepStrictEqual([...tileLayer(g, g.mem, addr).cells.keys()].filter(k => tileLayer(g, g.mem, addr).cells[k] >> 18 & 1), [20 * D.MAP_W + 3]);
  for (const mode of ['MODE_HELP', 'MODE_HELP2', 'MODE_HELP3', 'MODE_LOG']) {
    g.poke('st_mode', D[mode]);
    assert.ok(tileLayer(g, g.mem, addr).cells.filter(c => c === TEXT).length > 400, mode);
  }
  g.poke('st_banner', 3); g.poke('st_mode', D.MODE_LOOK);
  assert.ok(!tileLayer(g, g.mem, addr).cells.includes(TEXT), 'the depth banner is drawn on the plain map only');
  g.poke('st_mode', D.MODE_MAP);
  assert.strictEqual(tileLayer(g, g.mem, addr).cells.filter(c => c === TEXT).length, D.BANNER_W + 2);
  for (const state of Object.values(GAME)) { g.poke('st_game_state', state); assert.strictEqual(!!tileLayer(g, g.mem, addr), state === GAME.PLAY, `state ${state}`); }
});

test('a part is told where one lies: not for a tracer or a blast that looks like it, and on any tint', async () => {
  const g = await solo(), addr = g.lastBlockAddr, S = g.sym, cols = g.mem[addr];
  g.poke('st_banner', 0);
  const i = tileLayer(g, g.mem, addr).cells.findIndex((v, k) => v & 64 && !((v >> 7) & 7) && (v & 63) === 2), x = i & (D.MAP_W - 1), y = i >> D.MAP_SHIFT;
  const over = cell => { g.mem[addr + 4 + (D.VIEW_ROW + y) * cols + D.VIEW_COL + x] = cell; const v = tileLayer(g, g.mem, addr).cells[i]; return [(v >> 7) & 7, (v >> 10) & 15]; };
  assert.deepStrictEqual(over(47 | D.A_VFX_SHOT), [OVER.GLYPH, 0], 'a diagonal shot');
  const it = S.st_items + 31 * D.ITEM_SIZE;
  g.mem[it + D.I_PART] = 9; g.mem[it + D.I_X] = x; g.mem[it + D.I_Y] = y;
  assert.deepStrictEqual(over(42 | D.FG_WHITE), [OVER.ITEM, 2]);
  for (const bg of [D.A_THREAT_BG, D.A_LOOK_BG, D.A_STRIKE_BG]) assert.deepStrictEqual(over(42 | D.FG_WHITE | bg), [OVER.ITEM, 2]);
  assert.deepStrictEqual(over(42 | D.A_VFX_BLAST), [OVER.GLYPH, 0], 'a blast over it');
});

test('layerDiff sends what changed; every robot, part and named tile has a drawing', () => {
  const a = new Int32Array(1536), b = Int32Array.from(a);
  b[3] = 9; b[1500] = 1 << 18;
  assert.deepStrictEqual(layerDiff(a, b), [3, 9, 1500, 1 << 18]);
  assert.deepStrictEqual(layerDiff(b, b), []);
  assert.strictEqual(layerDiff(null, a).length, 3072);
  for (let t = 1; t <= 11; t++) assert.strictEqual(ROBOTS[t].length, 16, `robot ${t}`);
  for (let k = 1; k <= 5; k++) assert.strictEqual(PARTS[k].length, 16, `part ${k}`);
  const drawn = new Set([D.T_ROCK, D.T_FLOOR, D.T_WALL, D.RK_ACCENT_A, D.RK_ACCENT_B, 31, 44]);   // drawn by code; 31 and 44 are unused
  for (let k = 0; k <= D.RK_LAST; k++) if (k < D.RK_WALL0 || k >= D.RK_WALL0 + 16) assert.ok(drawn.has(k) || BY_KIND[k], `render kind ${k} has a drawing`);
  for (const [k, name] of Object.entries(BY_KIND)) assert.ok(+k <= D.RK_LAST && THINGS[name], `kind ${k}`);
});

test('the page\'s terminal reads what the server writes, however it is cut', () => {
  const s = '\x1b[?1049h\x1b[48;2;1;2;3m\x1b[2J\x1b[2;5H\x1b[1m\x1b[38;2;255;0;16mHi \x1b7\x1b[31;100HZ\x1b8there\x07\r\n═\x1b[0mx';
  const whole = new Screen();
  whole.write(s);
  assert.deepStrictEqual(whole.cells[COLS + 4], { ch: 'H', fg: '#ff0010', bg: '#010203', bold: true });
  assert.strictEqual(whole.text().split('\n')[1], '    Hi there');
  assert.strictEqual(whole.text().split('\n')[2], '═x');
  assert.strictEqual(whole.cells[ROWS * COLS - 1].ch, 'Z');
  assert.strictEqual(whole.bells, 1);
  for (let cut = 1; cut < s.length; cut++) { const t = new Screen(); t.write(s.slice(0, cut)); t.write(s.slice(cut)); assert.deepStrictEqual(t.cells, whole.cells, `cut at ${cut}`); }
});
