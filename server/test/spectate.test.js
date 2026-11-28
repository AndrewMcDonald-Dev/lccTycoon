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
function term(name, rows = 31, cols = 100, colorMode = 'truecolor') {
  return { name, rows, cols, colorMode, vt: new VTerm(rows, cols), raw: '', onWrite: null,
    write(s) { this.vt.write(s); this.raw += s; if (this.onWrite) this.onWrite(); }, close() {} };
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
    assert.match(hud(bob.conn), /RIVALS/, 'racers keep their own rival line');
    key(room, cat, '\r');                                      // Enter while spectating does not ready up
    assert.strictEqual(cat.ready, false);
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
    key(room, cat, '\x1b');                                    // F2 split across packets: Esc, then O Q
    assert.strictEqual(cat.watch, null, 'a lone Esc goes back to the lobby');
    key(room, cat, 'OQ');
    assert.ok(room.members.includes(cat), 'the rest of the split sequence is not read as q');
    key(room, cat, 's');
    key(room, cat, '\t');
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

    cat.conn.vt = new VTerm(31, 120);                          // resize: a fresh terminal is repainted in full
    room.resize(cat, 31, 120);
    await until(() => gameRows(cat.conn).split('\n').map(l => l.slice(0, 100).trimEnd()).join('\n') === gameRows(ann.conn).split('\n').map(l => l.trimEnd()).join('\n'));
    cat.conn.vt = new VTerm(31, 100);
    room.resize(cat, 31, 100);
    room.resize(cat, 20, 80);                                  // too small: back to the lobby
    assert.strictEqual(cat.watch, null);
    key(room, cat, 's');
    assert.strictEqual(cat.watch, null, 'a small window cannot spectate');
    room.resize(cat, 31, 100);
    key(room, cat, 's');
    assert.strictEqual(cat.watch, ann);
    await until(() => gameRows(cat.conn) === gameRows(ann.conn));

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
    let annAt = 0, catAt = 0;                                  // when each terminal was written the new screen
    ann.conn.onWrite = () => { if (!annAt && gameRows(ann.conn) !== before) annAt = performance.now(); };
    cat.conn.onWrite = () => { if (annAt && !catAt && gameRows(cat.conn) === gameRows(ann.conn)) catAt = performance.now(); };
    ann.game.pushKeys('?');                                    // help screen: a big change on ann's screen
    await until(() => annAt);
    key(room, cat, 'b'); key(room, cat, 's');                   // a full repaint inside the delay window
    room.resize(cat, 31, 101); room.resize(cat, 31, 100);       // and two resize repaints
    assert.strictEqual(gameRows(cat.conn), before, 'a repaint does not show the live screen early');
    await until(() => catAt);
    assert.ok(catAt - annAt >= delay - 5, `shown ${Math.round(catAt - annAt)} ms after ann saw it`);
    // the delay line holds about delay / FRAME_MS frames, not the whole race
    assert.ok(ann.frames.length <= delay / 50 + 5, `${ann.frames.length} frames buffered`);
  } finally { room.close(); }
});

test('a racer who is destroyed stops being watched; back in the lobby they can spectate the racers still going', async () => {
  for (const delay of [0, 400]) {
    const room = new Room({ build: game, pollMs: 50, countdownMs: 0, endScreenMs: 60000, spectateDelayMs: delay });
    try {
      const [ann, bob] = await startRace(room, ['ann', 'bob']);
      const cat = room.join(term('cat', 31, 100, '256'));       // its own color mode
      await wait(delay + 100);
      key(room, cat, 's');
      assert.strictEqual(cat.watch, ann);
      ann.game.poke('st_core_hp', 0); ann.game.poke('st_game_state', GAME.DEAD);
      await until(() => ann.result && cat.watch === bob);       // ann is on her end screen: cat follows bob
      await until(() => gameRows(cat.conn) === gameRows(bob.conn) && /SPECTATING bob/.test(hud(cat.conn)));
      assert.ok(ann.game, 'ann is still on her end screen');
      assert.match(cat.conn.raw, /\x1b\[[0-9;]*38;5;/, 'cat draws in its own 256-color mode');
      assert.doesNotMatch(cat.conn.raw, /38;2;/);
      await until(() => { if (ann.game) key(room, ann, ' '); return !ann.game; });   // ann leaves her end screen (after its grace frames)
      key(room, ann, 's');
      assert.strictEqual(ann.watch, bob, 'only bob is still racing');
      await until(() => gameRows(ann.conn) === gameRows(bob.conn));
      key(room, cat, ']');
      assert.strictEqual(cat.watch, bob, 'nobody else to cycle to');
    } finally { room.close(); }
  }
});

test('a racer switch in the middle of a split escape sequence still drops the rest of it', async () => {
  const room = new Room({ build: game, pollMs: 50, countdownMs: 0, endScreenMs: 0 });
  try {
    const [ann, bob] = await startRace(room, ['ann', 'bob']);
    const cat = room.join(term('cat'));
    key(room, cat, 's');
    key(room, cat, '\x1bO');                                   // the first half of F2
    key(room, ann, '\x03');                                    // ann gives up: cat moves to bob mid-sequence
    assert.strictEqual(cat.watch, bob);
    key(room, cat, 'Q');                                       // the end of F2, not q
    assert.ok(room.members.includes(cat));
    assert.strictEqual(cat.watch, bob);
  } finally { room.close(); }
});

test('spectators never see a winner\'s end screen, even between polls', async () => {
  const room = new Room({ build: game, pollMs: 60000, countdownMs: 0, endScreenMs: 60000 });
  try {
    const [ann, bob] = await startRace(room, ['ann', 'bob']);
    const cat = room.join(term('cat'));
    key(room, cat, 's');
    ann.game.poke('st_game_state', GAME.WON);                  // no poll runs: only ann's own frames can tell
    await until(() => cat.watch === bob);
    assert.ok(ann.result && ann.result.outcome === 'won');
    await until(() => gameRows(cat.conn) === gameRows(bob.conn));
    assert.doesNotMatch(cat.conn.raw, /SURFACE REACHED|RUN SUMMARY/);
  } finally { room.close(); }
});

test('a spectator whose terminal throws cannot stop a racer\'s game or the room', async () => {
  const room = new Room({ build: game, pollMs: 50, countdownMs: 0, endScreenMs: 60000 });
  try {
    const [ann, bob, eve] = await startRace(room, ['ann', 'bob', 'eve']);
    const cat = room.join(term('cat')), dan = room.join(term('dan'));
    key(room, cat, 's');
    key(room, dan, 's');
    cat.conn.write = () => { throw new Error('channel gone'); };
    ann.game.pushKeys('.');                                    // live frames and HUD polls to the broken spectator
    await until(() => ann.game.stats().turns >= 1);
    await wait(150);
    ann.game.poke('st_game_state', GAME.WON);                  // a switch from inside ann's present
    await until(() => cat.watch === bob && dan.watch === bob);
    await wait(150);
    assert.ok(ann.game && !ann.game.stopped, 'ann is still on her end screen');
    key(room, bob, '\x03');                                    // a forfeit switches both spectators on
    assert.deepStrictEqual([cat.watch, dan.watch], [eve, eve]);
    room.leave(eve);                                           // the last racer leaves: race over
    assert.ok(!room.members.includes(eve));
    assert.deepStrictEqual([cat.watch, dan.watch], [null, null]);
  } finally { room.close(); }
});
