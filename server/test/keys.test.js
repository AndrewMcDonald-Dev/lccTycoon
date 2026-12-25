'use strict';
// Movement key schemes (lobby 'm'): vi / WASD / numpad keys reach the game VM translated,
// by the game's mode when the game reads them, so menus still get the keys as typed.
const test = require('node:test');
const assert = require('node:assert');
const { buildGame } = require('../server');
const { GAME } = require('../vm');
const { Room } = require('../room');
const T = require('../text');

const game = buildGame();
const D = game.defines;
const SEED = 1234;
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await wait(20); }
  throw new Error('timed out waiting for condition');
}
const conn = (name, out = []) => ({ name, rows: 31, cols: 100, colorMode: 'truecolor', out, write: s => out.push(s), close() {} });
const key = (room, m, s) => room.input(m, Buffer.from(s));
const idx = (x, y) => (y << D.MAP_SHIFT) | x;
const DIRS = { N: [0, -1], S: [0, 1], W: [-1, 0], E: [1, 0], NW: [-1, -1], NE: [1, -1], SW: [-1, 1], SE: [1, 1] };
const KEYS = {
  vi: { N: 'k', S: 'j', W: 'h', E: 'l', NW: 'y', NE: 'u', SW: 'b', SE: 'n' },
  wasd: { N: 'w', S: 's', W: 'a', E: 'd', NW: 'q', NE: 'e', SW: 'z', SE: 'c' },
  numpad: { N: '8', S: '2', W: '4', E: '6', NW: '7', NE: '9', SW: '1', SE: '3' },
};

// One racer in a room with the given scheme (picked with lobby 'm' presses), in map play.
async function race(presses) {
  const room = new Room({ build: game, pollMs: 50, countdownMs: 0, autoStartMs: 0, seed: () => SEED });
  const m = room.join(conn('ann'));
  for (let i = 0; i < presses; i++) key(room, m, 'm');
  key(room, m, '\r');
  await until(() => m.game && m.game.peek('st_game_state') === GAME.PLAY && m.game.lastBlockAddr != null);
  return { room, m, g: m.game };
}
const pos = g => [g.peek('st_px'), g.peek('st_py')];
// A direction from the start onto a plain floor tile with no robot on it.
function openDir(g, names = Object.keys(DIRS)) {
  const [x, y] = pos(g);
  return names.find(d => {
    const nx = x + DIRS[d][0], ny = y + DIRS[d][1];
    if (g.mem[g.sym.st_map + idx(nx, ny)] !== D.T_FLOOR) return false;
    for (let i = 0; i < D.MAX_ENEMIES; i++) {
      const e = g.sym.st_enemies + i * D.ENEMY_SIZE;
      if (g.mem[e + D.E_TYPE] && g.mem[e + D.E_X] === nx && g.mem[e + D.E_Y] === ny) return false;
    }
    return true;
  });
}

test('the lobby shows the viewer\'s movement keys and [m] cycles vi -> WASD -> numpad -> vi, for that member only', async () => {
  const room = new Room({ build: game, autoStartMs: 0 });
  try {
    const [a, b] = ['ann', 'bob'].map(n => room.join(conn(n)));
    await until(() => a.lobbyText && a.lobbyText.includes(T.keyScheme.vi));
    for (const s of ['wasd', 'numpad', 'vi']) {
      key(room, a, 'm');
      assert.strictEqual(a.keys, s);
      await until(() => a.lobbyText.includes(T.keyScheme[s]));
      assert.match(a.lobbyText, new RegExp(`> ann .*\\(you\\)  ${T.keyTag(s).replace(/[[\]]/g, '\\$&')}`), 'the viewer\'s row names the scheme');
    }
    key(room, a, 'M');
    assert.strictEqual(a.keys, 'wasd');
    await until(() => a.lobbyText.includes(T.keyScheme.wasd));
    assert.strictEqual(b.keys, 'vi');
    assert.ok(b.lobbyText.includes(T.keyScheme.vi));
    for (const line of Object.values(T.keyScheme)) assert.ok(line.length <= 96, `fits the 100-column lobby: ${line}`);
    key(room, a, 't');                                  // while typing a chat line, m is a letter
    key(room, a, 'm');
    assert.strictEqual(a.keys, 'wasd');
    assert.strictEqual(a.typing, 'm');
  } finally { room.close(); }
});

for (const [presses, scheme] of [[0, 'vi'], [1, 'wasd'], [2, 'numpad']]) {
  test(`${scheme}: a move key moves the player that way`, async () => {
    const { room, m, g } = await race(presses);
    try {
      assert.strictEqual(m.keys, scheme);
      const d = openDir(g);
      assert.ok(d, 'an open tile next to the start');
      const [x, y] = pos(g);
      key(room, m, KEYS[scheme][d]);
      await until(() => g.peek('st_px') !== x || g.peek('st_py') !== y);
      assert.deepStrictEqual(pos(g), [x + DIRS[d][0], y + DIRS[d][1]], `${KEYS[scheme][d]} moved ${d}`);
      // every direction key reads as its vi-key in map mode
      assert.strictEqual(g.peek('st_mode'), D.MODE_MAP);
      for (const dir of Object.keys(DIRS)) assert.strictEqual(g.mapKey(KEYS[scheme][dir]), KEYS.vi[dir], `${scheme} ${dir}`);
    } finally { room.close(); }
  });
}

test('wasd: commands a move key took are on i p C, Q still quits, and arrows are never translated', async () => {
  const { room, m, g } = await race(1);
  try {
    const mode = () => g.peek('st_mode');
    const back = async () => { key(room, m, '\x1b'); await until(() => mode() === D.MODE_MAP); };
    // no open door next to the start: close door (C) asks for a direction
    for (const [k, want] of [['i', D.MODE_EQUIP], ['p', D.MODE_TOGGLE], ['C', D.MODE_CLOSE], ['Q', D.MODE_QUIT]]) {
      key(room, m, k);
      await until(() => mode() === want).catch(() => { throw new Error(`${k}: mode ${mode()}, want ${want}`); });
      await back();
    }
    // Arrow keys: ESC [ D is left, though D alone is a WASD move (east) and a run key.
    const d = openDir(g, ['W', 'E', 'N', 'S']);
    assert.ok(d, 'an open tile N/S/E/W of the player');
    const [x, y] = pos(g);
    key(room, m, `\x1b[${{ N: 'A', S: 'B', E: 'C', W: 'D' }[d]}`);
    await until(() => g.peek('st_px') !== x || g.peek('st_py') !== y);
    assert.deepStrictEqual(pos(g), [x + DIRS[d][0], y + DIRS[d][1]], `arrow moved ${d}`);
  } finally { room.close(); }
});

test('numpad: menu digits are not moves -- w then 1 holds fire on the first weapon, sent in one chunk', async () => {
  const { room, m, g } = await race(2);
  try {
    const [x, y] = pos(g);
    const off = g.peek('st_wpn_off'), turn = g.peek('st_turn');
    key(room, m, 'w1');                                  // the 1 arrives before the game has read the w
    await until(() => g.peek('st_wpn_off') !== off);
    assert.strictEqual(g.peek('st_mode'), D.MODE_MAP);
    assert.deepStrictEqual(pos(g), [x, y], 'the 1 was not a move (SW)');
    assert.strictEqual(g.peek('st_turn'), turn);
  } finally { room.close(); }
});

test('wasd: function keys and Shift+arrows reach the game untranslated, and keys after them are keys again', async () => {
  const { room, g } = await race(1);
  try {
    const read = s => [...s].map(ch => g.mapKey(ch)).join('');
    for (const seq of ['\x1b[A', '\x1b[1;2D', '\x1b[24~', '\x1bOP', '\x1bOS', '\x1bOD', '\x1b[[A', '\x1b[[D']) assert.strictEqual(read(`${seq}d`), `${seq}l`, JSON.stringify(seq));
    assert.strictEqual(read('\x1bd'), '\x1bl', 'Esc, then a move key');
  } finally { room.close(); }
});
