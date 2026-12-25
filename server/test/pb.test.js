'use strict';
// The personal-best ghost and split time: a racer's own best earlier run on the same seed, start and rules.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const display = require(path.join(__dirname, '../../tools/lib/display'));
const { buildGame } = require('../server');
const { RaceGame, GAME } = require('../vm');
const { Room } = require('../room');
const { Replays } = require('../replays');

const game = buildGame();
const D = game.defines;
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await wait(5); }
  throw new Error('timed out waiting for condition');
}
const conn = (name, extra = {}) => { const out = []; return { name, rows: 31, cols: 100, colorMode: 'truecolor', out, write: s => out.push(s), close() {}, ...extra }; };
const key = (room, m, s) => room.input(m, Buffer.from(s));
const plain = s => s.replace(/\x1b\[[^@-~]*[@-~]/g, '').replace(/\x1b[78]/g, '');
const WHERE = { build: 'b', seed: 7, race: { startDepth: 0, chassis: 0, mods: 0 } };
const run = (over = {}) => ({ seed: 7, pokes: {}, end: 'frame', frames: 100, final: {}, hash: '', splits: [], events: [], track: [], ...over });
const add = (s, who, result, where = {}) => s.add(run({ seed: where.seed ?? 7 }), { at: `2026-12-25T12:00:00.${String(s.list.length).padStart(3, '0')}Z`, build: where.build || 'b',
  race: { mode: 'random', ...WHERE.race, ...where.race }, who, result: { place: 1, kills: 0, turns: 10, ...result } });

test('the best run is the player\'s own, on the same build, seed, start and rules, in board order', () => {
  const s = new Replays(null), ann = { handle: 'ann', fp: 'SHA256:ann', id: 1 }, bob = { handle: 'bob', fp: null, id: 2 };
  add(s, ann, { outcome: 'quit', best: 10, ms: 900 });
  assert.strictEqual(s.best(WHERE, ann), null, 'a run that never climbed is no best run');
  add(s, ann, { outcome: 'dead', best: 6, ms: 5000 });
  const top = add(s, ann, { outcome: 'dead', best: 4, ms: 9000 });
  add(s, ann, { outcome: 'dead', best: 5, ms: 2000 });
  add(s, bob, { outcome: 'won', best: 0, ms: 1000 });
  add(s, ann, { outcome: 'won', best: 0, ms: 1000 }, { seed: 8 });
  add(s, ann, { outcome: 'won', best: 0, ms: 1000 }, { build: 'c' });
  add(s, ann, { outcome: 'won', best: 0, ms: 1000 }, { race: { startDepth: 5 } });
  add(s, ann, { outcome: 'won', best: 0, ms: 1000 }, { race: { mods: 2 } });
  assert.strictEqual(s.best(WHERE, { fp: 'SHA256:ann', id: 77 }), top, 'a key is known again on a new connection');
  assert.ok(s.best(WHERE, { fp: null, id: 2 }), 'a guest\'s own run, while connected');
  assert.strictEqual(s.best(WHERE, { fp: null, id: 3 }), null, 'another guest has none');
});

test('best runs come back from disk for a key, not for a guest, and only for the race\'s own rules', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scrap-pb-')), room = new Room({ build: game, pollMs: 1000, replays: new Replays(dir) });
  try {
    const save = (who, mods) => room.replays.add(run({ hash: 'x', final: { best: 8 }, frames: 1 }), { at: `2026-12-25T12:00:0${mods}.000Z`, build: room.buildId, race: { mode: 'random', startDepth: 0, chassis: 0, mods }, who, result: { place: 1, outcome: 'quit', best: 8, ms: 5, turns: 1, kills: 0 } });
    save({ handle: 'ann', fp: 'SHA256:ann', id: 1 }, 0); save({ handle: 'ann', fp: 'SHA256:ann', id: 1 }, 2); save({ handle: 'bob', fp: null, id: 2 }, 4);
    room.replays = new Replays(dir);
    assert.strictEqual(room.replays.list.length, 3);
    const best = (who, mods) => { room.race = { seed: 7, sprint: 0, chassis: 0, mods }; const b = room.bestRun(who); room.race = null; return b; };
    for (const mods of [0, 2]) assert.strictEqual(best({ name: 'ann', fp: 'SHA256:ann', id: 50 }, mods).race.mods, mods);
    assert.strictEqual(best({ name: 'ann', fp: 'SHA256:ann', id: 50 }, 1), null);
    assert.strictEqual(best({ name: 'bob', fp: null, id: 2 }, 4), null);
  } finally { room.race = null; room.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

// A racer VM stopped inside a present in map play.
async function solo(opts) {
  let stopped = false;
  const g = new RaceGame({ build: game, seed: 1234, race: true, rows: 31, cols: 100, onOutput() {}, onExit() {},
    onPresent() { if (!stopped && g.peek('st_game_state') === GAME.PLAY && g.peek('st_mode') === D.MODE_MAP) { stopped = true; g.stop(); } }, ...opts });
  g.start();
  await until(() => stopped);
  return g;
}

test('the ghost follows the recorded path by race time, only on seen bare tiles of the same floor and deck, under rivals', async () => {
  const pb = { track: [], splits: [], result: { ms: 60000 } };
  let rivals = [];
  const g = await solo({ pb, rivals: () => rivals });
  const addr = g.lastBlockAddr, depth = g.peek('st_depth'), px = g.peek('st_px'), py = g.peek('st_py');
  const idx = (x, y) => (y << D.MAP_SHIFT) | x, fov = (x, y) => g.mem[g.sym.st_fov + idx(x, y)];
  const cell = (x, y) => 4 + (D.VIEW_ROW + y) * display.readBlock(g.mem, addr).cols + D.VIEW_COL + x;
  const floors = [];
  let dark = null;
  for (let y = 0; y < D.MAP_H; y++) for (let x = 0; x < D.MAP_W; x++) {
    if (g.mem[g.sym.st_map + idx(x, y)] !== D.T_FLOOR || (x === px && y === py)) continue;
    if (fov(x, y) & D.FOV_KNOWN) floors.push([x, y]); else if (!fov(x, y)) dark = [x, y];
  }
  const shown = floors.filter(([x, y]) => { rivals = [{ depth, route: 0, x, y }]; return g.ghostFrame(addr); });
  rivals = [];
  const [a, b] = shown;
  assert.ok(a && b && dark);
  pb.track.push([10, 1000, depth, 0, ...a], [20, 2000, depth, 0, ...b], [30, 3000, depth, 0, ...dark], [40, 4000, depth - 1, 0, ...a], [50, 5000, depth, D.ROUTE_SUPPLY, ...a], [60, 6000, depth, 0, ...a]);
  const at = ms => { g.pbStep = 0; g.startedAt = performance.now() - ms; const f = g.ghostFrame(addr); return f && f.mem; };
  const mark = D.FG_MAGENTA | 64;
  assert.strictEqual(at(500), null, 'not before the first step');
  assert.strictEqual(at(1500)[cell(...a)] & 0xFFF, mark);
  assert.strictEqual(at(2500)[cell(...b)] & 0xFFF, mark);
  assert.strictEqual(at(3500), null, 'an unexplored tile never shows it');
  assert.strictEqual(at(4500), null, 'another depth');
  assert.strictEqual(at(5500), null, 'another deck');
  assert.strictEqual(at(6500)[cell(...a)] & 0xFFF, mark);
  assert.strictEqual(at(60500), null, 'gone when that run was over');
  rivals = [{ depth, route: 0, x: a[0], y: a[1] }];
  assert.strictEqual(at(6500)[cell(...a)] & 0xFFF, D.FG_GRAY | 64, 'a rival on the same tile is drawn');
  rivals = [];
  g.poke('st_mode', D.MODE_HELP);
  assert.strictEqual(at(6500), null, 'not over a menu or help page');
  g.poke('st_mode', D.MODE_MAP); g.poke('st_game_state', GAME.DEAD);
  assert.strictEqual(at(6500), null, 'not on the end screen');
});

test('the split time: difference at the last floor, growing once the best run was through the next one', () => {
  const room = new Room({ build: game, pollMs: 1000 });
  try {
    const pb = { splits: [{ depth: 10, ms: 100 }, { depth: 9, ms: 20000 }, { depth: 8, ms: 50000 }] };
    const m = { result: null, game: { startedAt: 0, opts: { pb }, splits: [{ depth: 10, ms: 110 }] } };
    assert.strictEqual(room.pbDelta(m, 5000), 10);
    assert.strictEqual(room.pbDelta(m, 26000), 6000, 'the best run left Depth 10 six seconds ago');
    m.game.splits.push({ depth: 9, ms: 15000 });
    assert.strictEqual(room.pbDelta(m, 30000), -5000);
    assert.strictEqual(room.pbDelta(m, 62000), 12000);
    m.game.splits.push({ depth: 8, ms: 62000 });
    assert.strictEqual(room.pbDelta(m, 999999), 12000, 'the best run ended on this floor');
    m.game.splits.push({ depth: 7, ms: 70000 });
    assert.strictEqual(room.pbDelta(m, 999999), 'new');
    m.game.splits.pop(); m.game.splits.pop(); m.result = { ms: 40000 };
    assert.strictEqual(room.pbDelta(m, 999999), -5000, 'a finished run\'s clock has stopped');
    m.game.opts.pb = null;
    assert.strictEqual(room.pbDelta(m, 999999), null);
  } finally { room.close(); }
});

test('the split shares row 31 with rivals: it never costs a name or an event anything', () => {
  const room = new Room({ build: game, pollMs: 1000 });
  try {
    const setup = n => {
      const racers = Array.from({ length: n }, (_, i) => ({ name: `racer${i}`, fp: null, result: null, game: { startedAt: 0, splits: [{ depth: 10, ms: 0 }, { depth: 9, ms: 32000 }],
        opts: { pb: i ? null : { splits: [{ depth: 10, ms: 0 }, { depth: 9, ms: 20000 }] } }, stats: () => ({ depth: 9, best: 9, core: 40, kills: 0, turns: 0 }), stop() {} } }));
      room.race = { racers, events: [], runs: new Map() };
      return racers[0];
    };
    for (let n = 1; n <= 8; n++) {
      const me = setup(n), text = room.hudText(me, 100, 40000);
      assert.ok(text.length <= 100);
      const none = setup(n);
      none.game.opts.pb = null;
      const rest = t => t.replace(/PB \S+ {2}/, '').replace(/^.*?(?= {2})/, '');      // names, statuses, event
      assert.strictEqual(rest(text).trim(), rest(room.hudText(none, 100, 40000)).trim(), text);
      setup(n);
      assert.strictEqual((text.match(/ D9 C40/g) || []).length, n - 1, text);
      if (n <= 6) assert.match(text, /PB \+0:12/, `${n} racers: ${text}`);
      if (n > 1) {
        room.race.events.push({ name: 'racer1', kind: 'climb', depth: 9, at: 40000 });
        const busy = room.hudText(me, 100, 40000);
        me.game.opts.pb = null;
        assert.strictEqual(rest(busy).trim(), rest(room.hudText(me, 100, 40000)).trim(), `the split never costs an event: ${busy}`);
      }
    }
    room.race = null;
  } finally { room.race = null; room.close(); }
});

test('a rematch shows the split time against the run just finished', async () => {
  const room = new Room({ build: game, pollMs: 20, countdownMs: 0, endScreenMs: 0, autoStartMs: 0, seed: () => 7 });
  try {
    const a = room.join(conn('ann'));
    const race = async () => { key(room, a, '\r'); await until(() => a.game && a.game.livePos); };
    await race();
    assert.strictEqual(a.game.opts.pb, null, 'no earlier run on this seed');
    a.game.poke('st_climb', 1); a.game.pushKeys('.');       // take a floor
    await until(() => a.game.splits.length === 2);
    key(room, a, '\x03');
    await until(() => room.phase === 'lobby');
    key(room, a, 'r');
    a.conn.out.length = 0;
    await race();
    assert.ok(a.game.opts.pb && a.game.opts.pb.track.length, 'the best run is loaded');
    await until(() => /PB [+-]\d:\d\d {2}solo run/.test(plain(a.conn.out.join(''))));
  } finally { room.close(); }
});
