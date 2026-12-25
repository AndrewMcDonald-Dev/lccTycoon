'use strict';
// Lobby votes on the race setup: starting chassis (issue #23) and rule modifiers (issue #36).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildGame } = require('../server');
const { GAME } = require('../vm');
const { Room } = require('../room');
const { Store } = require('../store');
const T = require('../text');

const game = buildGame();
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'scrap-setup-'));
process.on('exit', () => fs.rmSync(tempRoot, { recursive: true, force: true }));
const tempDir = () => fs.mkdtempSync(path.join(tempRoot, 'd'));
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await wait(20); }
  throw new Error('timed out waiting for condition');
}
const conn = (name, fp = null) => ({ name, fp, rows: 31, cols: 100, colorMode: 'truecolor', write() {}, close() {} });
const key = (room, m, s) => room.input(m, Buffer.from(s));
const vote = (room, m, digits) => { for (const k of ['v', digits, 'v']) key(room, m, k); };
const outcome = room => { const s = room.setup(); return [s.chassis, s.mods]; };
const newRoom = opts => new Room({ build: game, seed: () => 7, pollMs: 20, countdownMs: 0, endScreenMs: 0, ...opts });
const parts = g => Array.from({ length: 8 }, (_, i) => g.mem[game.symbols.st_slots + i * game.defines.SLOT_SIZE]);

test('the ballot page: v opens it, digits vote and take back, v / Enter / Esc close it', async () => {
  const room = newRoom();
  try {
    const m = room.join(conn('ann'));
    key(room, m, 'v');
    assert.strictEqual(m.ballot, true);
    key(room, m, '2'); key(room, m, '5'); key(room, m, '9');
    assert.deepStrictEqual(m.vote, { chassis: 1, mods: 0b10001 });
    assert.deepStrictEqual(room.chat, [], 'digits are votes here, not taunts');
    await until(() => m.lobbyText && m.lobbyText.includes(T.ballotTitle));
    assert.ok(m.lobbyText.includes(T.ballotRow(2, T.chassis[1], 1, true, true)));
    assert.ok(m.lobbyText.includes(T.ballotResult({ chassis: 1, mods: 0b10001 })));
    key(room, m, '2'); key(room, m, '5');
    assert.deepStrictEqual(m.vote, { chassis: null, mods: 0b10000 }, 'the same key takes a vote back');
    key(room, m, '\r');
    assert.deepStrictEqual([m.ballot, m.ready], [false, false], 'Enter leaves the page without readying up');
    await until(() => m.lobbyText.includes(T.setupLine({ chassis: 0, mods: 0b10000 })));
    key(room, m, 'v'); key(room, m, '\x1b');
    assert.strictEqual(m.ballot, false);
    key(room, m, 'v'); key(room, m, '\x1b[B');
    assert.strictEqual(m.ballot, true, 'an arrow key is not Esc');
    for (const l of room.ballotLines(m)) assert.ok(l.length <= 96, l);
    assert.ok(room.ballotLines(m).length <= 30);
    key(room, m, 'q');
    assert.deepStrictEqual(room.members, []);
  } finally { room.close(); }
});

test('counting: most chassis votes win, ties are Standard; rules need more than half; only ready players count once someone is', () => {
  const room = newRoom({ countdownMs: 60000, autoStartMs: 0 });
  try {
    const [a, b, c, d] = ['ann', 'bob', 'cat', 'dan'].map(n => room.join(conn(n)));
    assert.deepStrictEqual(outcome(room), [0, 0]);
    vote(room, a, '46'); vote(room, b, '26');
    assert.deepStrictEqual(outcome(room), [0, 0], 'chassis tied 1-1; loot 2 of 4 is not a majority');
    vote(room, c, '467');
    assert.deepStrictEqual(outcome(room), [3, 2], 'Bare Core 2-1; loot 3 of 4, no recycling 1 of 4');
    key(room, b, '\r'); key(room, d, '\r');
    assert.deepStrictEqual(outcome(room), [1, 0], 'bob and dan race: only their votes count');
    key(room, d, '\r');
    assert.deepStrictEqual(outcome(room), [1, 2]);
    key(room, b, 'd');
    assert.deepStrictEqual(outcome(room), [0, 0], 'the daily race ignores votes');
    assert.ok(room.lobbyLines(a).includes(T.setupDaily));
  } finally { room.close(); }
});

test('a vote that changes the outcome restarts the countdown; one that does not leaves it alone', () => {
  const room = newRoom({ countdownMs: 60000 });
  try {
    const m = room.join(conn('ann'));
    key(room, m, '\r');
    assert.strictEqual(room.phase, 'countdown');
    key(room, m, 'v');
    room.countdownEnds -= 5000;
    const ends = room.countdownEnds;
    key(room, m, '1');
    assert.strictEqual(room.countdownEnds, ends, 'Standard Frame was the outcome already');
    key(room, m, '3');
    assert.ok(room.countdownEnds > ends);
    assert.strictEqual(room.phase, 'countdown');
  } finally { room.close(); }
});

test('the voted setup reaches every racer\'s game, the race label, the history and never the personal bests', async () => {
  const dir = tempDir();
  const store = new Store(dir);
  const room = newRoom({ store });
  try {
    const a = room.join(conn('ann', 'SHA256:ann')), b = room.join(conn('bob'));
    vote(room, a, '358'); vote(room, b, '358');
    key(room, a, '\r'); key(room, b, '\r');
    await until(() => [a, b].every(m => m.game && m.game.stats().state === GAME.PLAY));
    for (const m of [a, b]) {
      assert.deepStrictEqual(['st_chassis', 'st_mods', 'st_core_hp', 'st_alarm_mult'].map(l => m.game.peek(l)), [2, 0b1001, 20, 2]);
      assert.deepStrictEqual(parts(m.game), [5, 5, 9, 12, 0, 0, 19, 0], 'Anvil Rig');
    }
    a.game.poke('st_game_state', GAME.WON);
    b.game.poke('st_game_state', GAME.WON);
    await until(() => room.phase === 'lobby' && room.lastRace);
    assert.ok(T.lastHeader(room.lastRace).endsWith('seed #0007, Anvil Rig, glass core, 2x alarm'), T.lastHeader(room.lastRace));
    const log = JSON.parse(fs.readFileSync(path.join(dir, 'races.jsonl'), 'utf8'));
    assert.deepStrictEqual([log.chassis, log.rules], ['Anvil Rig', ['glass core', '2x alarm']]);
    const p = store.profile('SHA256:ann');
    assert.deepStrictEqual([p.races, p.bestDepth, p.fastestWinMs], [1, null, null]);
    assert.deepStrictEqual(outcome(room), [2, 0b1001], 'votes stay for the next race');
  } finally { room.close(); }
});

test('a player who leaves and changes the outcome restarts the countdown', () => {
  const room = newRoom({ countdownMs: 60000 });
  try {
    const [a, b] = ['ann', 'bob'].map(n => room.join(conn(n)));
    vote(room, b, '5');
    key(room, a, '\r'); key(room, b, '\r');
    assert.strictEqual(room.phase, 'countdown');
    room.countdownEnds -= 5000;
    const ends = room.countdownEnds;
    key(room, a, 'q');
    assert.deepStrictEqual([outcome(room), room.phase], [[0, 1], 'countdown']);
    assert.ok(room.countdownEnds > ends, 'bob sees the new setup for a full countdown');
  } finally { room.close(); }
});

test('race labels fit 96 columns with their titles; long ones use the panel letters', () => {
  const long = { seed: 0xFFFF, custom: true, sprint: 5, chassis: 0, mods: 31 };
  for (const l of [T.lastHeader(long), T.chronicleTitle(long)]) {
    assert.ok(l.length <= 96, l);
    assert.ok(l.endsWith('seed #FFFF, sprint from Depth 5, Standard Frame +GLNAW'), l);
  }
  assert.ok(T.lastHeader({ seed: 7, chassis: 1, mods: 1 }).endsWith('seed #0007, Zipper Core, glass core'));
  assert.ok(T.setupLine({ chassis: 0, mods: 31 }).length <= 96);
  assert.ok(T.ballotResult({ chassis: 0, mods: 31 }).length <= 96);
});

test('the profile line copes with a player who has only raced special setups', () => {
  assert.ok(!/null/.test(T.profile({ handle: 'ann', races: 1, wins: 1, bestDepth: null, fastestWinMs: null })));
});

test('rule and chassis tables match the game', () => {
  const d = game.defines;
  assert.strictEqual(T.chassis.length, d.CHASSIS_COUNT);
  assert.strictEqual(T.rules.length, d.RMOD_COUNT);
  assert.deepStrictEqual([d.RMOD_GLASS, d.RMOD_LOOT, d.RMOD_NORECYCLE, d.RMOD_ALARM, d.RMOD_WHEELS], [1, 2, 4, 8, 16]);
});
