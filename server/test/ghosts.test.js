'use strict';
// Live rival ghosts: a dim '@' on a racer's map where a rival on the same depth and deck stands,
// only on tiles that racer has already seen and only where the bare tile shows.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const VTerm = require(path.join(__dirname, '..', '..', 'tools/lib/vterm'));
const display = require(path.join(__dirname, '..', '..', 'tools/lib/display'));
const { buildGame } = require('../server');
const { RaceGame, GAME } = require('../vm');
const { Room } = require('../room');

const game = buildGame();
const D = game.defines;
const SEED = 1234;
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await wait(20); }
  throw new Error('timed out waiting for condition');
}
function term(name, rows = 31, cols = 100) {
  return { name, rows, cols, colorMode: 'truecolor', vt: new VTerm(rows, cols),
    write(s) { this.vt.write(s); }, close() {} };
}
const key = (room, m, s) => room.input(m, Buffer.from(s));
const GHOST_FG = display.ansiSgr(D.FG_GRAY >> 8, 0, 'truecolor').match(/38;2;[\d;]+?(?=;48)/)[0];   // the ghost's gray foreground
const isGhost = (c, x, y) => c.vt.grid[D.VIEW_ROW + y][D.VIEW_COL + x] === '@' && c.vt.attr[D.VIEW_ROW + y][D.VIEW_COL + x].includes(GHOST_FG);

const idx = (x, y) => (y << D.MAP_SHIFT) | x;
const fovAt = (g, x, y) => g.mem[g.sym.st_fov + idx(x, y)];
const kindAt = (g, x, y) => g.mem[g.sym.st_map + idx(x, y)];
const cellAddr = (g, x, y) => g.lastBlockAddr + 4 + (D.VIEW_ROW + y) * display.readBlock(g.mem, g.lastBlockAddr).cols + D.VIEW_COL + x;
// The cell the tile layer draws for (x, y), as render.ap computes it (st_depth's band table).
function bareCell(g, x, y) {
  const depth = g.peek('st_depth');
  const tbl = g.sym[depth >= D.BAND_SLAG_MIN ? 'ren_tbl_slag' : depth >= D.BAND_CONDUIT_MIN ? 'ren_tbl_conduit' : 'ren_tbl_intake'];
  return g.mem[tbl + (fovAt(g, x, y) << D.RK_SHIFT) + g.mem[g.sym.st_rmap + idx(x, y)]];
}
function findTile(g, pred) {
  for (let y = 0; y < D.MAP_H; y++) for (let x = 0; x < D.MAP_W; x++) if (pred(x, y)) return { x, y };
  return null;
}

// A single racer VM, stopped inside a present (a complete frame) once stopWhen(g) holds in map play.
async function soloGame(stopWhen = () => true, keys = '') {
  let rivals = [], stopped = false;
  const vt = new VTerm(31, 100);
  const g = new RaceGame({ build: game, seed: SEED, race: true, rows: 31, cols: 100, onOutput: s => vt.write(s), onExit() {},
    onPresent() { if (!stopped && g.peek('st_game_state') === GAME.PLAY && g.peek('st_mode') === D.MODE_MAP && stopWhen(g)) { stopped = true; g.stop(); } },
    rivals: () => rivals });
  g.start();
  if (keys) g.pushKeys(keys);
  try { await until(() => stopped, 15000); } catch (e) { g.stop(); throw e; }
  return { g, vt, set(list) { rivals = list; } };
}

test('a rival on the same depth draws as a ghost on a seen bare tile, and only there', async () => {
  const { g, vt, set } = await soloGame();
  const addr = g.lastBlockAddr, depth = g.peek('st_depth');
  const b = display.readBlock(g.mem, addr), n = 4 + b.rows * b.cols;
  const px = g.peek('st_px'), py = g.peek('st_py');
  const seen = findTile(g, (x, y) => (x !== px || y !== py) && kindAt(g, x, y) === D.T_FLOOR && (fovAt(g, x, y) & D.FOV_KNOWN) && g.mem[cellAddr(g, x, y)] === bareCell(g, x, y));
  assert.ok(seen, 'a seen, bare floor tile');
  set([{ depth, route: 0, x: seen.x, y: seen.y }]);
  const f = g.ghostFrame(addr);
  assert.ok(f, 'a ghost is drawn');
  const ghosted = f.mem.slice();                            // f.mem is the racer's reused buffer
  assert.strictEqual(f.mem[cellAddr(g, seen.x, seen.y) - addr] & 0x0FFF, D.FG_GRAY | 64, 'gray @');
  let diff = 0;
  for (let i = 0; i < n; i++) if (f.mem[i] !== g.mem[addr + i]) diff++;
  assert.strictEqual(diff, 1, 'only the ghost cell differs from the game frame');

  // An unexplored floor tile draws exactly as its fov-0 bare cell (blank), so only the FOV_KNOWN gate stops it.
  const dark = findTile(g, (x, y) => kindAt(g, x, y) === D.T_FLOOR && fovAt(g, x, y) === 0);
  assert.ok(dark, 'an unexplored floor tile');
  assert.strictEqual(g.mem[cellAddr(g, dark.x, dark.y)], bareCell(g, dark.x, dark.y), 'it shows its bare (blank) cell');
  set([{ depth, route: 0, x: dark.x, y: dark.y }]);
  assert.strictEqual(g.ghostFrame(addr), null, 'an unexplored tile never shows a ghost');

  set([{ depth: depth - 1, route: 0, x: seen.x, y: seen.y }]);
  assert.strictEqual(g.ghostFrame(addr), null, 'a rival on another depth is not drawn');
  set([{ depth, route: D.ROUTE_SUPPLY, x: seen.x, y: seen.y }]);
  assert.strictEqual(g.ghostFrame(addr), null, 'a rival on another deck at this depth (another floor) is not drawn');
  set([{ depth, route: 0, x: px, y: py }]);
  assert.strictEqual(g.ghostFrame(addr), null, 'a rival on the player tile never covers the player');

  const cell = cellAddr(g, seen.x, seen.y), wasCell = g.mem[cell];
  g.mem[cell] = D.FG_RED | 'r'.charCodeAt(0);              // something else drawn there (a robot, a cursor, an overlay)
  set([{ depth, route: 0, x: seen.x, y: seen.y }]);
  assert.strictEqual(g.ghostFrame(addr), null, 'a cell that is not the bare tile is never covered');
  g.mem[cell] = wasCell;

  g.poke('st_mode', D.MODE_HELP);
  assert.strictEqual(g.ghostFrame(addr), null, 'no ghosts outside map play (help, log, menus)');
  g.poke('st_mode', D.MODE_MAP);
  for (const st of [GAME.DEAD, GAME.WON]) {
    g.poke('st_game_state', st);
    assert.strictEqual(g.ghostFrame(addr), null, 'no ghosts on the end screens');
  }
  g.poke('st_game_state', GAME.PLAY);

  // Between presents the game may be mid-update (mid-climb: new st_depth, old floor's st_fov), so a
  // repaint never composes ghosts from live memory: it redraws the frame as it was presented.
  set([{ depth, route: 0, x: seen.x, y: seen.y }]);
  g.repaint();
  assert.ok(!isGhost({ vt }, seen.x, seen.y), 'a repaint does not compose new ghosts');

  // A terminal smaller than the game clamps cells to its edge (a ghost could land on the player): no ghosts.
  g.repaint(31, 99);
  assert.strictEqual(g.ghostFrame(addr), null, 'no ghosts while the terminal is smaller than the game');
  g.ghostCopy = ghosted;                                      // even a frame presented with a ghost before the resize
  g.repaint(31, 99);
  assert.ok(!isGhost({ vt }, seen.x, seen.y), 'a repaint while too small draws no ghost');
  g.ghostCopy = null;
  g.repaint(31, 100);

  set([{ depth, route: 0, x: -1, y: seen.y }, { depth, route: 0, x: D.MAP_W, y: 0 }]);
  assert.strictEqual(g.ghostFrame(addr), null, 'off-map positions are ignored');
  set([]);
  assert.strictEqual(g.ghostFrame(addr), null);
});

test('a remembered tile out of sight shows a ghost', async () => {
  // Auto-explore until some floor tile is remembered (FOV_KNOWN, not visible) and drawn bare.
  const remembered = g => findTile(g, (x, y) => kindAt(g, x, y) === D.T_FLOOR && fovAt(g, x, y) === D.FOV_KNOWN && g.mem[cellAddr(g, x, y)] === bareCell(g, x, y));
  const { g, set } = await soloGame(remembered, 'o');
  const t = remembered(g);
  set([{ depth: g.peek('st_depth'), route: 0, x: t.x, y: t.y }]);
  const f = g.ghostFrame(g.lastBlockAddr);
  assert.ok(f, 'a ghost is drawn on the remembered tile');
  assert.strictEqual(f.mem[cellAddr(g, t.x, t.y) - g.lastBlockAddr] & 0xFF, 64);
});

test('a ghost error only costs the ghosts, never the racer\'s game', async () => {
  let exited = null, frames = 0;
  const vt = new VTerm(31, 100), logged = [];
  const g = new RaceGame({ build: game, seed: SEED, race: true, onOutput: s => vt.write(s), onExit: r => { exited = r; },
    onPresent() { frames++; }, rivals: () => { throw null; } });   // eslint-disable-line no-throw-literal
  const err = console.error;
  console.error = m => logged.push(m);
  try {
    g.start();
    await until(() => g.livePos && frames > 5);
    assert.strictEqual(exited, null);
    assert.strictEqual(vt.grid[D.VIEW_ROW + g.peek('st_py')][D.VIEW_COL + g.peek('st_px')], '@', 'the plain frame is still sent');
    assert.strictEqual(logged.filter(m => /rival ghosts/.test(m)).length, 1, 'logged once, not every frame');
  } finally { console.error = err; g.stop(); }
});

test('in a race each racer sees the other as a ghost, spectators do not, and a rival out of the race goes away', async () => {
  const room = new Room({ build: game, pollMs: 50, countdownMs: 0, endScreenMs: 0, seed: () => SEED });
  try {
    const ms = ['ann', 'bob'].map(n => room.join(term(n)));
    for (const m of ms) key(room, m, '\r');
    const [ann, bob] = ms;
    await until(() => room.phase === 'race' && ms.every(m => m.game && m.game.livePos));
    // Same seed, same start: ann's own '@' hides bob's ghost. Walk ann onto a tile bob shows bare.
    const g = ann.game, sx = g.peek('st_px'), sy = g.peek('st_py');
    const dirs = { h: [-1, 0], l: [1, 0], k: [0, -1], j: [0, 1], y: [-1, -1], u: [1, -1], b: [-1, 1], n: [1, 1] };
    const step = Object.keys(dirs).find(k => {
      const x = sx + dirs[k][0], y = sy + dirs[k][1];
      return kindAt(g, x, y) === D.T_FLOOR && (fovAt(bob.game, x, y) & D.FOV_KNOWN) && bob.game.mem[cellAddr(bob.game, x, y)] === bareCell(bob.game, x, y);
    });
    assert.ok(step, 'a bare floor tile next to the start');
    g.pushKeys(step);
    const [x, y] = [sx + dirs[step][0], sy + dirs[step][1]];
    await until(() => isGhost(bob.conn, x, y));               // bob sees ann
    await until(() => isGhost(ann.conn, sx, sy));             // ann sees bob
    assert.notStrictEqual(bob.game.mem[cellAddr(bob.game, x, y)] & 0xFF, 64, 'game memory is never changed');

    bob.game.repaint();                                       // a repaint between frames keeps the presented ghost
    assert.ok(isGhost(bob.conn, x, y));

    const cat = room.join(term('cat'));                       // a spectator sees bob's plain screen
    key(room, cat, 's');
    if (cat.watch !== bob) key(room, cat, ']');
    assert.strictEqual(cat.watch, bob);
    const row = c => { const r = [...c.vt.text().split('\n')[D.VIEW_ROW + y]]; r[D.VIEW_COL + x] = ''; return r.join(''); };
    await until(() => row(cat.conn) === row(bob.conn) && cat.conn.vt.grid[D.VIEW_ROW + y][D.VIEW_COL + x] !== ' ');   // cat shows bob's screen
    assert.ok(!isGhost(cat.conn, x, y), 'no ghost on the spectator screen');

    // Rivals are placed where they stood at their own last frame: a VM paused mid-turn (mid-climb,
    // the depth changed before x/y) is not read.
    const at = { ...g.livePos };
    g.mem[g.sym.st_depth] = at.depth - 1;
    g.mem[g.sym.st_px] = at.x + 1;
    assert.deepStrictEqual(room.rivalPositions(bob), [at]);
    g.mem[g.sym.st_depth] = at.depth;
    g.mem[g.sym.st_px] = at.x;

    g.endState = GAME.DEAD;                                   // a rival on its end screen is not on the map
    assert.deepStrictEqual(room.rivalPositions(bob), []);
    g.endState = null;
    key(room, ann, '\x03');                                   // ann gives up: bob's own frames (no input) drop her ghost
    await until(() => !isGhost(bob.conn, x, y));
  } finally { room.close(); }
});
