'use strict';
// Sprint races (a shallower start) and custom seeds typed in the lobby (issue #38).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildGame } = require('../server');
const { GAME } = require('../vm');
const { Room } = require('../room');
const { Store, dailySeed } = require('../store');
const T = require('../text');

const game = buildGame();
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'scrap-modes-'));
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
const now = () => Date.UTC(2026, 10, 25, 12, 0);
const date = '2026-11-25';
const tmpStore = () => { const dir = tempDir(); return { dir, store: new Store(dir) }; };

// Ready up, check the racer's game at the start, then win and wait for the lobby.
async function race(room, m, check) {
  const before = room.lastRace;
  key(room, m, '\r');
  await until(() => room.phase === 'race' && m.game && m.game.stats().state === GAME.PLAY);
  if (check) check(m.game);
  m.game.poke('st_game_state', GAME.WON);
  await until(() => room.phase === 'lobby' && room.lastRace !== before);
  return room.lastRace;
}

test('a sprint race starts every racer at the sprint depth; a normal race still starts at Depth 10', async () => {
  const { dir, store } = tmpStore();
  const room = new Room({ build: game, store, now, seed: () => 7, pollMs: 20, countdownMs: 0, endScreenMs: 0 });
  try {
    const m = room.join(conn('ann', 'SHA256:ann'));
    await race(room, m, g => assert.deepStrictEqual([g.peek('st_depth'), g.peek('st_depth_best')], [10, 10]));
    key(room, m, 'd');                             // daily on, then sprint: sprint turns daily off
    key(room, m, 'p');
    assert.deepStrictEqual([room.daily, room.sprint], [false, true]);
    await until(() => m.lobbyText && m.lobbyText.includes(T.sprintOn(5)));
    const last = await race(room, m, g => {
      assert.deepStrictEqual([g.peek('st_depth'), g.peek('st_depth_best')], [5, 5]);
      assert.strictEqual(g.peek('st_seed'), 7, 'same seed path as any race');
    });
    assert.strictEqual(last.sprint, 5);
    assert.strictEqual(last.daily, null);
    await until(() => m.lobbyText && m.lobbyText.includes('Last race -- seed #0007, sprint from Depth 5'));
    const log = fs.readFileSync(path.join(dir, 'races.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.deepStrictEqual(log.map(r => [r.mode, r.sprint]), [['random', undefined], ['random', 5]]);
    key(room, m, 'd');                             // daily turns sprint off: daily races are always the full climb
    assert.deepStrictEqual([room.daily, room.sprint], [true, false]);
    key(room, m, 'p');
    await race(room, m, g => assert.strictEqual(g.peek('st_depth'), 5));
    assert.deepStrictEqual(store.board(date, room.buildId, dailySeed(date)).entries, [], 'sprint races never reach the daily board');
  } finally { room.close(); }
});

test('a typed custom seed is used for the next race, shown in the lobby, and never ranked', async () => {
  const { dir, store } = tmpStore();
  const room = new Room({ build: game, store, now, seed: () => 7, pollMs: 20, countdownMs: 0, endScreenMs: 0 });
  try {
    const m = room.join(conn('ann', 'SHA256:ann'));
    const b = room.join(conn('bob'));
    key(room, m, 'd');                             // daily first: a custom seed replaces it
    key(room, m, 'c');
    assert.strictEqual(m.seedBuf, '');
    key(room, m, '1x2q3\x1b[A5\x7f4');            // non-hex letters and an arrow key dropped; q does not leave; Backspace
    key(room, m, '9');                             // at most 4 digits
    assert.strictEqual(m.seedBuf, '1234');
    assert.ok(room.members.includes(m));
    assert.deepStrictEqual(room.chat, [], 'digits are seed digits, not taunts');
    await until(() => m.lobbyText && m.lobbyText.includes(T.seedPrompt('1234')));
    key(room, m, '\r');
    assert.strictEqual(m.seedBuf, null);
    assert.deepStrictEqual([room.custom, room.daily], [0x1234, false]);
    assert.strictEqual(room.phase, 'lobby', 'the Enter that sets a seed does not ready up');
    await until(() => b.lobbyText && b.lobbyText.includes(T.seedCustom(0x1234)), 2000);   // room-wide
    key(room, b, 'q');
    key(room, m, 'c');
    key(room, m, 'ab\x1b');                        // Esc cancels: the seed stays
    assert.deepStrictEqual([m.seedBuf, room.custom], [null, 0x1234]);
    const last = await race(room, m, g => assert.strictEqual(g.peek('st_seed'), 0x1234));
    assert.deepStrictEqual([last.seed, last.custom, last.daily], [0x1234, true, null]);
    await until(() => m.lobbyText && m.lobbyText.includes('Last race -- custom seed #1234'));
    const log = fs.readFileSync(path.join(dir, 'races.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.deepStrictEqual(log.map(r => [r.mode, r.seed]), [['custom', 0x1234]]);
    assert.deepStrictEqual(store.board(date, room.buildId, dailySeed(date)).entries, []);
    key(room, m, 'c');
    key(room, m, '\r');                            // empty: back to a random seed
    assert.strictEqual(room.custom, null);
    assert.strictEqual((await race(room, m)).seed, 7);
    key(room, m, 'c');
    key(room, m, 'f\r');
    key(room, m, 'r');                             // rematch replaces a custom seed
    assert.deepStrictEqual([room.custom, room.rematch], [null, true]);
  } finally { room.close(); }
});

test('sprint splits leave out the start depth', () => {
  const splits = [{ depth: 5, ms: 0 }, { depth: 4, ms: 61000 }];
  assert.strictEqual(T.splits(splits, 90000, 93, 5), 'Splits: D4 1:01  (end 1:30)');
  assert.strictEqual(T.splits([{ depth: 10, ms: 0 }, ...splits], 90000), 'Splits: D5 0:00  D4 1:01  (end 1:30)');
});

test('lobby key lines fit in 96 columns', () => {
  for (const l of [T.lobbyKeys, T.lobbyKeysRematch, T.waitingKeys, T.seedPrompt('FFFF'), T.seedCustom(0xFFFF), T.sprintOn(5)]) assert.ok(l.length <= 96, `${l.length}: ${l}`);
});
