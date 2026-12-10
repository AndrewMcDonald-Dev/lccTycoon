'use strict';
// Finish times on one monotonic clock, and the post-race results table in the lobby.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const VTerm = require(path.join(__dirname, '..', '..', 'tools/lib/vterm'));
const { buildGame } = require('../server');
const { GAME } = require('../vm');
const { Room } = require('../room');
const T = require('../text');

const game = buildGame();
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await wait(20); }
  throw new Error('timed out waiting for condition');
}
function term(name, rows = 31, cols = 100) {
  return { name, rows, cols, colorMode: 'truecolor', vt: new VTerm(rows, cols), write(s) { this.vt.write(s); }, close() {} };
}
const key = (room, m, s) => room.input(m, Buffer.from(s));
async function startRace(room, names) {
  const ms = names.map(n => room.join(term(n)));
  for (const m of ms) key(room, m, '\r');
  await until(() => room.phase === 'race' && ms.every(m => m.game && m.game.stats().state === GAME.PLAY));
  return ms;
}

test('every racer\'s splits and finish time run from one race start on the monotonic clock', async () => {
  const room = new Room({ build: game, pollMs: 50, countdownMs: 0, endScreenMs: 0 });
  try {
    const racers = await startRace(room, ['ann', 'bob', 'cat', 'dan']);
    const t0 = room.race.startedAt;
    assert.ok(t0 > 0 && t0 <= performance.now(), `race start ${t0} is a performance.now() reading, not wall-clock time`);
    for (const m of racers) assert.strictEqual(m.game.startedAt, t0, `${m.name}'s VM times run from the race start`);
    const [ann, bob, cat, dan] = racers;
    dan.game.poke('st_depth', 0);                    // dan surfaces first (the Surface is depth 0), then bob, inside one poll
    dan.game.poke('st_game_state', GAME.WON);
    await until(() => dan.game.endState === GAME.WON, 1000);
    await wait(5);
    bob.game.poke('st_game_state', GAME.WON);
    key(room, cat, '\x03');                          // cat gives up, ann is destroyed
    ann.game.poke('st_game_state', GAME.DEAD);
    await until(() => room.phase === 'lobby');
    const res = room.lastResults;
    assert.deepStrictEqual(res.map(r => `${r.name}:${r.outcome}`), ['dan:won', 'bob:won', 'ann:dead', 'cat:quit']);
    for (const r of res) assert.strictEqual(r.ms, Math.max(0, Math.round(r.at - t0)), `${r.name}'s time is its finish minus the race start`);
    assert.ok(res[0].ms < res[1].ms, `the first to surface has the shorter time (${res[0].ms} < ${res[1].ms})`);
    const surf = res[0].chronicle.splits.find(s => s.depth === 0);
    assert.ok(surf && Math.abs(surf.ms - res[0].ms) <= 1, `dan's Surface split (${surf && surf.ms}) is his finish time (${res[0].ms})`);
  } finally { room.close(); }
});

test('the lobby shows a post-race table with each racer\'s parts salvaged, lost and recycled', async () => {
  const room = new Room({ build: game, pollMs: 50, countdownMs: 0, endScreenMs: 0 });
  try {
    const [ann, bob] = await startRace(room, ['ann', 'bob']);
    ann.game.poke('st_stat_salvaged', 7); ann.game.poke('st_stat_lost', 3); ann.game.poke('st_stat_recycled', 5);
    bob.game.poke('st_stat_salvaged', 2); bob.game.poke('st_stat_lost', 4); bob.game.poke('st_stat_recycled', 1);
    await wait(100);                                 // a frame passes, so the pokes are in game memory at the finish
    ann.game.poke('st_game_state', GAME.WON);
    key(room, bob, '\x03');
    await until(() => room.phase === 'lobby');
    const [first, second] = room.lastResults;
    assert.deepStrictEqual([first.name, first.chronicle.salvaged, first.chronicle.lost, first.chronicle.recycled], ['ann', 7, 3, 5]);
    assert.deepStrictEqual([second.name, second.chronicle.salvaged, second.chronicle.lost, second.chronicle.recycled], ['bob', 2, 4, 1]);
    const want = [T.resultsHead, T.resultsRow(first), T.resultsRow(second)];
    for (const m of [ann, bob]) {
      await until(() => want.every(l => m.conn.vt.text().includes(l.trimEnd())));
      const screen = m.conn.vt.text().split('\n');
      const at = screen.findIndex(l => l.includes(T.resultsHead.trimEnd()));
      assert.ok(at > 0 && /Last race/.test(screen[at - 1]), 'the table sits right under the last-race header');
      assert.ok(screen[at + 1].includes(T.resultsRow(first).trimEnd()) && screen[at + 2].includes(T.resultsRow(second).trimEnd()), 'rows in place order');
    }
  } finally { room.close(); }
});

test('the results table fits a 100-column lobby with eight racers and eight players', () => {
  const room = new Room({ build: game, pollMs: 50, countdownMs: 0 });
  try {
    const outcomes = ['won', 'dead', 'quit', 'left', 'crashed', 'dead', 'quit', 'crashed'];
    const members = outcomes.map((_, i) => room.join(term(`racer_name_${i}x`.slice(0, 12))));
    room.lastRace = { seed: 0xBEEF, daily: null };
    room.lastResults = outcomes.map((outcome, i) => ({ place: i + 1, name: members[i].name, outcome, depth: outcome === 'won' ? 0 : 10, best: outcome === 'won' ? 0 : 10,
      ms: 999 * 60000 + 59999, kills: 99999, turns: 99999, chronicle: { salvaged: 999, lost: 999, recycled: 999, splits: [], loadout: [] } }));
    for (const l of [T.resultsHead, ...room.lastResults.map(T.resultsRow)]) assert.ok(l.length <= 96, `${l.length} chars: ${l}`);
    const lines = room.lobbyLines(members[0]);
    assert.ok(lines.length <= 30, `lobby is ${lines.length} lines; rows 2-31 hold 30`);
    assert.ok(lines.includes(T.resultsHead) && lines.includes(T.resultsRow(room.lastResults[7])), 'the whole table is in the lobby');
  } finally { room.close(); }
});
