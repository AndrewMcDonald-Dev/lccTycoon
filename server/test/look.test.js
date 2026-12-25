'use strict';
// Glyph packs and palettes (lobby 'g' and 'o'): each member's own terminal, the same game for everyone.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const display = require(path.join(__dirname, '../../tools/lib/display'));
const { buildGame } = require('../server');
const { GAME } = require('../vm');
const { Room } = require('../room');
const T = require('../text');

const game = buildGame();
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await wait(20); }
  throw new Error('timed out waiting for condition');
}
const conn = (name, colorMode = 'truecolor', cols = 100) => { const out = []; return { name, rows: 31, cols, colorMode, out, write: s => out.push(s), close() {} }; };
const key = (room, m, s) => room.input(m, Buffer.from(s));
const plain = s => s.replace(/\x1b\[[^@-~]*[@-~]/g, '').replace(/\x1b[78]/g, '');
const lobbyText = m => plain(m.conn.out.join(''));

test('g and o cycle the member\'s own symbols and colors, and the lobby shows them', async () => {
  const room = new Room({ build: game, pollMs: 50, autoStartMs: 0 });
  try {
    const a = room.join(conn('ann')), b = room.join(conn('bob'));
    await until(() => a.lobbyText && b.lobbyText);
    assert.ok(lobbyText(a).includes('╔═·≈≡▒∩Θƒ=/&'), 'a sample of the map symbols');
    const seen = [];
    for (let i = 0; i < 3; i++) { key(room, a, 'g'); seen.push(a.glyphs); }
    assert.deepStrictEqual(seen, ['ascii', 'unicode', 'cp437']);
    const pals = [];
    for (let i = 0; i < 3; i++) { key(room, a, 'o'); pals.push(a.palette); }
    assert.deepStrictEqual(pals, ['high-contrast', 'colorblind', 'default']);
    a.conn.out.length = 0;
    key(room, a, 'g'); key(room, a, 'o');
    await until(() => a.lobbyText.includes(T.lookTag('ascii', 'high-contrast')));
    const out = a.conn.out.join('');
    assert.ok(!/[^\x00-\x7f]/.test(out), 'an ASCII lobby is 7-bit');
    assert.ok(plain(out).includes('##.}!"(0?=/&'));
    assert.ok(out.includes('48;2;0;0;0m'), 'high contrast paints a black canvas');
    assert.ok(b.glyphs === 'cp437' && b.palette === 'default' && b.lobbyText.includes(T.lookTag('cp437', 'default')), 'nobody else changes');
    for (const line of room.lobbyLines(a)) assert.ok(line.replace(/\x01/g, '').length + (line.includes(T.sampleMark) ? T.sample.length : 0) <= 96, `fits: ${line}`);
  } finally { room.close(); }
});

test('letters typed in chat or a seed do not change the look', async () => {
  const room = new Room({ build: game, pollMs: 50, autoStartMs: 0 });
  try {
    const a = room.join(conn('ann'));
    key(room, a, 't'); key(room, a, 'go go'); key(room, a, '\r');
    assert.strictEqual(room.chat[0].text, 'go go');
    assert.deepStrictEqual([a.glyphs, a.palette], ['cp437', 'default']);
  } finally { room.close(); }
});

test('racers and spectators each get their own look of the same game', async () => {
  const room = new Room({ build: game, pollMs: 50, countdownMs: 0, autoStartMs: 0, seed: () => 7 });
  try {
    const a = room.join(conn('ann')), b = room.join(conn('bob')), c = room.join(conn('cat', '256'));
    key(room, a, 'g');                             // ASCII
    key(room, b, 'g'); key(room, b, 'g'); key(room, b, 'o'); key(room, b, 'o');   // Unicode, colorblind
    key(room, c, 'g');
    key(room, a, '\r'); key(room, b, '\r');
    room.startRace();                              // cat is not ready: spectates
    await until(() => [a, b].every(m => m.game && m.game.peek('st_game_state') === GAME.PLAY && m.game.lastBlockAddr != null));
    a.conn.out.length = b.conn.out.length = c.conn.out.length = 0;
    a.game.repaint(); b.game.repaint();
    key(room, c, 's');
    await until(() => c.watch && c.conn.out.length > 2);
    const [ao, bo, co] = [a, b, c].map(m => m.conn.out.join(''));
    assert.ok(!/[^\x00-\x7f]/.test(ao) && !/[^\x00-\x7f]/.test(co));
    assert.match(bo, /⋅/);
    const cb = display.PALETTES.colorblind.fg[7].join(';');
    assert.ok(bo.includes(`38;2;${cb};`) && !ao.includes(`38;2;${cb};`));
    assert.ok(/38;5;\d+;48;5;\d+m/.test(co), 'the 256-color spectator stays in its color mode');
    // The same VM state for both racers: seed, map and cells.
    const D = game.defines, at = game.symbols.st_map;
    assert.deepStrictEqual(Array.from(a.game.mem.slice(at, at + D.MAP_SIZE)), Array.from(b.game.mem.slice(at, at + D.MAP_SIZE)));
  } finally { room.close(); }
});

test('a narrow lobby drops the sample instead of wrapping', async () => {
  const room = new Room({ build: game, pollMs: 50, autoStartMs: 0 });
  try {
    const a = room.join(conn('ann', 'truecolor', 80));
    await until(() => a.lobbyText);
    assert.ok(!a.conn.out.join('').includes('≈') && !a.conn.out.join('').includes('\x01'));
  } finally { room.close(); }
});
