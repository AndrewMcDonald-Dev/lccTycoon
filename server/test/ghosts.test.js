'use strict';
// Live rival ghosts: a dim '@' on a racer's map where a rival on the same depth stands,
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

// A single racer VM driven to map play, with a settable rival list.
async function soloGame(seed = 1234) {
  let rivals = [];
  const g = new RaceGame({ build: game, seed, race: true, rows: 31, cols: 100,
    onOutput() {}, onExit() {}, rivals: () => rivals });
  g.start();
  await until(() => g.peek('st_game_state') === GAME.PLAY && g.lastBlockAddr != null && g.peek('st_turn') === 0);
  return { g, set(list) { rivals = list; } };
}
const sym = (g, name) => g.sym[name];
const fovAt = (g, x, y) => g.mem[sym(g, 'st_fov') + ((y << D.MAP_SHIFT) | x)];
// A known tile near the player whose cell shows the bare tile (no robot, item or player on it).
function bareKnownTile(g) {
  const px = g.peek('st_px'), py = g.peek('st_py');
  for (let r = 1; r < 6; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
    const x = px + dx, y = py + dy;
    if (x < 0 || y < 0 || x >= D.MAP_W || y >= D.MAP_H || !(fovAt(g, x, y) & D.FOV_KNOWN)) continue;
    const kind = g.mem[sym(g, 'st_map') + ((y << D.MAP_SHIFT) | x)];
    if (kind !== D.T_FLOOR) continue;
    return { x, y };
  }
  throw new Error('no known floor tile near the player');
}
const cellAt = (g, frame, x, y) => {
  const b = display.readBlock(g.mem, g.lastBlockAddr);
  return frame.mem[4 + (D.VIEW_ROW + y) * b.cols + D.VIEW_COL + x];
};

test('a rival on the same depth draws as a ghost on a known bare tile, and only there', async () => {
  const { g, set } = await soloGame();
  try {
    g.stop();                                               // freeze the screen while we look at it
    const addr = g.lastBlockAddr, depth = g.peek('st_depth');
    const t = bareKnownTile(g);
    set([{ depth, x: t.x, y: t.y }]);
    const f = g.ghostFrame(addr);
    assert.ok(f, 'a ghost is drawn');
    assert.strictEqual(cellAt(g, f, t.x, t.y) & 0x0FFF, 0x0800 | 64, 'gray @');
    const b = display.readBlock(g.mem, addr);
    let diff = 0;
    for (let i = 0; i < 4 + b.rows * b.cols; i++) if (f.mem[i] !== g.mem[addr + i]) diff++;
    assert.strictEqual(diff, 1, 'only the ghost cell differs from the game frame');

    set([{ depth: depth - 1, x: t.x, y: t.y }]);
    assert.strictEqual(g.ghostFrame(addr), null, 'a rival on another depth is not drawn');

    set([{ depth, x: g.peek('st_px'), y: g.peek('st_py') }]);
    assert.strictEqual(g.ghostFrame(addr), null, 'a rival on the player tile never covers the player');

    const fov = sym(g, 'st_fov') + ((t.y << D.MAP_SHIFT) | t.x), was = g.mem[fov];
    g.mem[fov] = 0;
    set([{ depth, x: t.x, y: t.y }]);
    assert.strictEqual(g.ghostFrame(addr), null, 'an unexplored tile never shows a ghost');
    g.mem[fov] = was;

    const cell = addr + 4 + (D.VIEW_ROW + t.y) * b.cols + D.VIEW_COL + t.x, wasCell = g.mem[cell];
    g.mem[cell] = (D.FG_RED) | 'r'.charCodeAt(0);           // something else drawn there (a robot, a cursor, an overlay)
    assert.strictEqual(g.ghostFrame(addr), null, 'a cell that is not the bare tile is never covered');
    g.mem[cell] = wasCell;

    g.poke('st_mode', D.MODE_HELP);
    assert.strictEqual(g.ghostFrame(addr), null, 'no ghosts outside map play (help, log, menus)');
    g.poke('st_mode', D.MODE_MAP);

    set([{ depth, x: -1, y: t.y }, { depth, x: D.MAP_W, y: 0 }]);
    assert.strictEqual(g.ghostFrame(addr), null, 'off-map positions are ignored');
    set([]);
    assert.strictEqual(g.ghostFrame(addr), null);
  } finally { g.stop(); }
});

test('in a race each racer sees the other as a ghost on the screen it is sent, and loses it when the rival leaves', async () => {
  const room = new Room({ build: game, pollMs: 50, countdownMs: 0, endScreenMs: 0 });
  try {
    const ms = ['ann', 'bob'].map(n => room.join(term(n)));
    for (const m of ms) key(room, m, '\r');
    const [ann, bob] = ms;
    await until(() => room.phase === 'race' && ms.every(m => m.game && m.game.stats().state === GAME.PLAY && m.game.lastBlockAddr != null));
    // Same seed, same start: ann's own '@' hides bob's ghost. Walk ann onto a tile both have seen.
    const g = ann.game, sx = g.peek('st_px'), sy = g.peek('st_py');
    const dirs = { h: [-1, 0], l: [1, 0], k: [0, -1], j: [0, 1], y: [-1, -1], u: [1, -1], b: [-1, 1], n: [1, 1] };
    const step = Object.keys(dirs).find(k => {
      const x = sx + dirs[k][0], y = sy + dirs[k][1];
      return g.mem[g.sym.st_map + ((y << D.MAP_SHIFT) | x)] === D.T_FLOOR && (fovAt(bob.game, x, y) & D.FOV_KNOWN);
    });
    assert.ok(step, 'a floor tile next to the start');
    g.pushKeys(step);
    const [x, y] = [sx + dirs[step][0], sy + dirs[step][1]];
    await until(() => g.peek('st_px') === x && g.peek('st_py') === y);
    // bob's terminal shows a gray '@' where ann now stands; ann sees bob at the start tile.
    await until(() => bob.conn.vt.grid[D.VIEW_ROW + y][D.VIEW_COL + x] === '@' && bob.conn.vt.attr[D.VIEW_ROW + y][D.VIEW_COL + x].includes(GHOST_FG));
    await until(() => ann.conn.vt.grid[D.VIEW_ROW + sy][D.VIEW_COL + sx] === '@' && ann.conn.vt.attr[D.VIEW_ROW + sy][D.VIEW_COL + sx].includes(GHOST_FG));
    assert.notStrictEqual(bob.game.mem[bob.game.lastBlockAddr + 4 + (D.VIEW_ROW + y) * 100 + D.VIEW_COL + x] & 0xFF, 64, 'game memory is never changed');

    key(room, ann, '\x03');                                  // ann gives up: her ghost goes away
    bob.game.pushKeys('.');                                  // bob's next frame redraws the tile
    await until(() => bob.conn.vt.grid[D.VIEW_ROW + y][D.VIEW_COL + x] !== '@');
  } finally { room.close(); }
});
