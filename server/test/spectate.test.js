'use strict';
// Spectator mode: members who are not racing watch a racer's screen.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const VTerm = require(path.join(__dirname, '..', '..', 'tools/lib/vterm'));
const { buildGame } = require('../server');
const { GAME } = require('../vm');
const { Room } = require('../room');

const game = buildGame();
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await wait(20); }
  throw new Error('timed out waiting for condition');
}

// A member's terminal: a VTerm fed with everything the room writes to it.
function term(name, rows = 31, cols = 100) {
  const vt = new VTerm(rows, cols);
  return { name, rows, cols, colorMode: 'truecolor', vt, write: s => vt.write(s), close() {} };
}
const lines = c => c.vt.text().split('\n');
const gameRows = c => lines(c).slice(0, 30).join('\n');
const hud = c => lines(c)[30] || '';
const key = (room, m, s) => room.input(m, Buffer.from(s));

async function startRace(room, names) {
  const ms = names.map(n => room.join(term(n)));
  for (const m of ms) key(room, m, '\r');
  await until(() => room.phase === 'race' && ms.every(m => m.game && m.game.stats().state === GAME.PLAY && m.game.lastBlockAddr != null));
  return ms;
}

test('a late player spectates racers, cycles between them, follows a racer who leaves, and never holds up the race', async () => {
  const room = new Room({ build: game, pollMs: 50, countdownMs: 0, endScreenMs: 0 });
  try {
    const [ann, bob] = await startRace(room, ['ann', 'bob']);
    const cat = room.join(term('cat'));
    await until(() => /RACING/.test(gameRows(cat.conn)));
    assert.match(gameRows(cat.conn), /\[s\] spectate/);
    key(room, cat, 's');
    assert.strictEqual(cat.watch, ann);
    ann.game.pushKeys('.');                                   // ann acts: her screen changes, cat sees the same
    await until(() => ann.game.stats().turns >= 1 && gameRows(cat.conn) === gameRows(ann.conn));
    assert.match(hud(cat.conn), /SPECTATING ann \(Depth 10\)/);
    assert.match(gameRows(bob.conn), /RIVALS|Core|Depth/, 'racers keep their own screens');
    assert.match(room.lobbyLines(cat).join('\n'), /cat\s+WATCHING/, 'lobbies list the spectator as watching');

    key(room, cat, '\t');
    assert.strictEqual(cat.watch, bob);
    await until(() => gameRows(cat.conn) === gameRows(bob.conn) && /SPECTATING bob/.test(hud(cat.conn)));
    key(room, cat, ']');
    assert.strictEqual(cat.watch, ann, '] wraps around to the first racer');
    key(room, cat, '[');
    assert.strictEqual(cat.watch, bob);
    key(room, cat, '\x1b[A');                                  // an arrow key is not Esc
    assert.strictEqual(cat.watch, bob);

    key(room, bob, '\x03');                                    // bob gives up: cat moves on to ann
    assert.strictEqual(bob.game, null);
    assert.strictEqual(cat.watch, ann);
    await until(() => gameRows(cat.conn) === gameRows(ann.conn) && /SPECTATING ann/.test(hud(cat.conn)));

    key(room, cat, 'b');                                       // back to the lobby
    assert.strictEqual(cat.watch, null);
    await until(() => /Live standings/.test(gameRows(cat.conn)));
    key(room, cat, 's');
    assert.strictEqual(cat.watch, ann);
    key(room, cat, '\x1b');                                    // a lone Esc also goes back
    assert.strictEqual(cat.watch, null);
    key(room, cat, 's');

    room.resize(cat, 31, 120);                                 // resize: repainted in full
    await until(() => gameRows(cat.conn) === gameRows(ann.conn));
    room.resize(cat, 20, 80);                                  // too small: back to the lobby
    assert.strictEqual(cat.watch, null);
    key(room, cat, 's');
    assert.strictEqual(cat.watch, null, 'a small window cannot spectate');
    room.resize(cat, 31, 100);
    key(room, cat, 's');
    assert.strictEqual(cat.watch, ann);

    key(room, ann, '\x03');                                    // the last racer is out: the race ends with cat watching
    await until(() => room.phase === 'lobby');
    assert.strictEqual(cat.watch, null);
    assert.deepStrictEqual(room.lastResults.map(r => r.name).sort(), ['ann', 'bob'], 'the spectator is not in the results');
    await until(() => /Last race/.test(gameRows(cat.conn)));
  } finally { room.close(); }
});

test('the spectator who disconnects and the racer who disconnects leave nothing behind', async () => {
  const room = new Room({ build: game, pollMs: 50, countdownMs: 0, endScreenMs: 0 });
  try {
    const [ann, bob] = await startRace(room, ['ann', 'bob']);
    const cat = room.join(term('cat')), dan = room.join(term('dan'));
    key(room, cat, 's');
    key(room, dan, 's');
    key(room, dan, 'q');                                       // q leaves the server from spectator view too
    assert.ok(!room.members.includes(dan));
    room.leave(ann);                                           // ann disconnects: cat follows bob
    assert.strictEqual(cat.watch, bob);
    room.leave(bob);                                           // nobody left racing: race over, cat in the lobby
    assert.strictEqual(room.phase, 'lobby');
    assert.strictEqual(cat.watch, null);
  } finally { room.close(); }
});

test('with spectateDelayMs, spectators see each racer\'s screen that much later', async () => {
  const delay = 600;
  const room = new Room({ build: game, pollMs: 50, countdownMs: 0, endScreenMs: 0, spectateDelayMs: delay });
  try {
    const [ann] = await startRace(room, ['ann']);
    await wait(delay + 100);                                   // the delay line fills
    const cat = room.join(term('cat'));
    key(room, cat, 's');
    await until(() => gameRows(cat.conn) === gameRows(ann.conn));   // an idle racer: the delayed screen is the same
    assert.match(hud(cat.conn), /SPECTATING ann .*behind/);
    const before = gameRows(cat.conn);
    ann.game.pushKeys('?');                                    // help screen: a big change on ann's screen
    await until(() => gameRows(ann.conn) !== before);
    const t0 = Date.now();
    await wait(delay / 2);
    assert.strictEqual(gameRows(cat.conn), before, 'not shown before the delay');
    await until(() => gameRows(cat.conn) === gameRows(ann.conn));
    assert.ok(Date.now() - t0 >= delay / 2, `shown after ${Date.now() - t0} ms`);
    // the delay line holds about delay / FRAME_MS frames, not the whole race
    assert.ok(ann.frames.length <= delay / 50 + 5, `${ann.frames.length} frames buffered`);
  } finally { room.close(); }
});
