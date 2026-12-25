'use strict';
// Replays: what a race records plays back to the same end, headless and in the lobby viewer.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '../..');
const { verifyReplay, replayProblem, memHash } = require(path.join(ROOT, 'tools/lib/replay'));
const { buildGame } = require('../server');
const { GAME, RaceGame } = require('../vm');
const { Room } = require('../room');
const { Replays } = require('../replays');
const T = require('../text');

const game = buildGame();
const D = game.defines;
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await wait(5); }
  throw new Error('timed out waiting for condition');
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scrap-replays-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
const tmpDir = () => fs.mkdtempSync(path.join(tmp, 'd'));
const conn = (name, extra = {}) => { const out = []; return { name, rows: 31, cols: 100, colorMode: 'truecolor', out, write: s => out.push(s), close() {}, ...extra }; };
const key = (room, m, s) => room.input(m, Buffer.from(s));
const plain = s => s.replace(/\x1b\[[^@-~]*[@-~]/g, '').replace(/\x1b[78]/g, '');

// One recorded run of the VM alone, `script`: [frames to wait, keys] pairs, 50x real time.
async function record(opts, script, stop = g => g.stop()) {
  let exited = null;
  const g = new RaceGame({ build: game, race: true, onOutput() {}, onExit: r => { exited = r; }, ...opts });
  g.setSpeed(50);
  g.start();
  for (const [frames, keys] of script) {
    const at = g.frame + frames;
    await until(() => g.frame >= at || exited || g.endState !== null);
    g.pushKeys(keys);
  }
  const at = g.frame + 3;
  await until(() => g.frame >= at || exited || g.endState !== null);
  stop(g);
  return { g, run: g.takeReplay(), exited };
}
// The rest of a replay file, as the room adds it.
const full = run => ({ version: 1, game: 'scrap', build: require('../store').buildId(game), at: '2026-12-25T12:00:00.000Z',
  race: { mode: 'random', startDepth: 0, chassis: 0, mods: 0 }, player: { handle: 'ann', key: null }, result: { place: 1, outcome: { 2: 'dead', 3: 'won' }[run.final.state] || 'quit', best: run.final.best, ms: 1000, turns: run.final.turns, kills: run.final.kills }, ...run });
const LONG = [[2, 'o'], [40, 'o'], [30, 'z'], [35, 'jjj'], [3, 'KKuu'], [4, 'o'], [50, 'o'], [30, 'f'], [2, 'f'], [2, 'o'], [30, '\x1b[A\x1b[B'], [3, 'g'], [2, 'e'], [2, '\x1b'], [2, 'o'], [40, 'o'], [30, 'o']];

test('explore, rest, runs, menus and fights replay headless to the same stats, path and memory', async () => {
  let auto = 0, turns = 0;
  for (const [seed, extra] of [[0x9B3F, {}], [7, { startDepth: 5 }], [41000, { chassis: 1, mods: 0b11001 }]]) {
    const { g, run } = await record({ seed, ...extra }, LONG);
    assert.ok(run, 'a stopped run has a replay');
    const r = full(run);
    assert.strictEqual(replayProblem(r), null);
    const v = verifyReplay(game, JSON.parse(JSON.stringify(r)));
    assert.deepStrictEqual(v.problems, []);
    assert.ok(v.ok);
    turns += r.final.turns;
    auto += r.track.length;
    assert.strictEqual(memHash(g.mem), r.hash);
  }
  assert.ok(auto > 30 && turns > 30, `the runs go somewhere (${auto} steps, ${turns} turns)`);
});

test('a run stopped in the middle of a frame still ends its replay on a frame boundary', async () => {
  const { run } = await record({ seed: 7 }, [[2, 'o'], [10, 'o']], g => {
    while (g.sleepMs !== null || g.stopped) { clearTimeout(g.timer); g.timer = null; g.sleepMs = null; g.frame++; g.deliver(); g.running = true; }
    g.stop();                         // the frame has begun and not one instruction of it ran
  });
  assert.strictEqual(run.end, 'frame');
  assert.ok(verifyReplay(game, full(run)).ok);
});

test('quitting from the game replays to the halt; destroyed and surfaced runs end at that frame', async () => {
  const quit = await record({ seed: 7 }, [[2, 'o'], [10, ' '], [2, 'Q'], [3, 'y'], [5, '']]);
  assert.strictEqual(quit.exited, 'halt');
  assert.strictEqual(quit.run.end, 'halt');
  assert.deepStrictEqual(verifyReplay(game, full(quit.run)).problems, []);
  // Destroyed for real: a bare core that waits at depth 1 among its robots.
  const dead = await record({ seed: 3, startDepth: 1, chassis: 3, mods: 1 }, Array.from({ length: 400 }, () => [2, '....']));
  assert.strictEqual(dead.g.endState, GAME.DEAD, 'the run ended destroyed');
  assert.strictEqual(dead.run.final.state, GAME.DEAD);
  assert.deepStrictEqual(verifyReplay(game, full(dead.run)).problems, []);
});

test('wasd players are recorded as the game read their keys', async () => {
  const { run } = await record({ seed: 7, keys: 'wasd' }, [[2, 'wasd'], [3, 'DDSS'], [10, 'Z'], [20, 's']]);
  assert.ok(!run.events.some(([, k]) => /[wasd]/.test(k)), JSON.stringify(run.events));
  assert.ok(verifyReplay(game, full(run)).ok);
});

test('a changed key, frame, path or build is caught', async () => {
  const { run } = await record({ seed: 7 }, [[2, 'o'], [40, 'o'], [30, 'jjj']]);
  const r = full(run), edit = f => { const c = JSON.parse(JSON.stringify(r)); f(c); return verifyReplay(game, c); };
  assert.ok(edit(() => {}).ok);
  assert.ok(!edit(c => { c.events[1][1] = 'z'; }).ok);
  assert.ok(!edit(c => { c.events.at(-1)[0] += 1; c.frames += 1; }).ok);
  assert.ok(!edit(c => { c.seed ^= 1; }).ok);
  assert.ok(!edit(c => { c.final.kills = 99; }).ok);
  assert.ok(!edit(c => { c.track[3][4] += 1; }).ok);
  for (const [k, v] of [['best', 3], ['turns', 999], ['kills', 5]]) assert.match(edit(c => { c.result[k] = v; }).problems.join(), new RegExp(`result ${k}`));
  for (const o of ['won', 'dead']) assert.match(edit(c => { c.result.outcome = o; }).problems.join(), /did not end that way/);
  assert.match(edit(c => { c.build = '000000000000'; }).problems[0], /build/);
  for (const bad of [null, [], { version: 2 }, { ...r, events: [[5, 'a'], [5, 'b']] }, { ...r, pokes: { st_race: 'x' } }, { ...r, frames: -1 }]) assert.ok(replayProblem(bad), JSON.stringify(bad).slice(0, 60));
  // Whatever the lobby or the command line prints or looks up.
  const set = (k, f, v) => ({ ...r, [k]: f ? { ...r[k], [f]: v } : v });
  for (const [k, f, v] of [['race', 'chassis', 7], ['race', 'chassis', undefined], ['race', 'mods', 32], ['race', 'startDepth', -1], ['race', 'mode', 'x'], ['player', 'handle', '\x1b[31mX'], ['player', 'handle', ''],
    ['player', 'handle', 'a'.repeat(13)], ['player', 'key', 'SHA256:x'], ['result', 'outcome', '\x07'], ['result', 'place', '1'], ['at', '', '2026-12-25\x1b[2J'], ['build', '', 'b'], ['game', '', '../x']]) assert.ok(replayProblem(set(k, f, v)), `${k}.${f} = ${JSON.stringify(v)}`);
});

test('a race saves a replay per racer; lccgame.js replay accepts the files and refuses another build', async () => {
  const dir = tmpDir();
  const room = new Room({ build: game, pollMs: 20, countdownMs: 0, endScreenMs: 0, seed: () => 7, replays: new Replays(dir) });
  try {
    const a = room.join(conn('ann', { fp: 'SHA256:secret-fingerprint' })), b = room.join(conn('bob'));
    key(room, a, '\r'); key(room, b, '\r');
    await until(() => a.game && b.game && a.game.stats().state === GAME.PLAY && b.game.stats().state === GAME.PLAY);
    a.game.setSpeed(20); b.game.setSpeed(20);
    key(room, a, 'o'); key(room, b, 'z');
    await until(() => a.game.frame > 60 && b.game.frame > 30);
    key(room, a, '\x03');
    room.leave(b);                                 // a disconnect is saved too
    await until(() => room.phase === 'lobby');
    const files = fs.readdirSync(dir).sort();
    assert.strictEqual(files.length, 2);
    const text = files.map(f => fs.readFileSync(path.join(dir, f), 'utf8')).join('');
    assert.ok(!text.includes('secret-fingerprint'), 'no fingerprints in replay files');
    for (const f of files) {
      const r = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      assert.strictEqual(r.race.mode, 'random');
      assert.strictEqual(r.player.key !== null, r.player.handle === 'ann');
    }
    const cli = execFileSync('node', [path.join(ROOT, 'tools/lccgame.js'), 'replay', ...files.map(f => path.join(dir, f))], { encoding: 'utf8' });
    assert.strictEqual((cli.match(/^ok /gm) || []).length, 2, cli);
    const r = JSON.parse(fs.readFileSync(path.join(dir, files[0]), 'utf8'));
    const other = path.join(tmpDir(), 'other.json');
    fs.writeFileSync(other, JSON.stringify({ ...r, build: 'aaaaaaaaaaaa' }));
    const refused = spawnSync('node', [path.join(ROOT, 'tools/lccgame.js'), 'replay', other], { encoding: 'utf8' });
    assert.strictEqual(refused.status, 1);
    assert.match(refused.stdout, /recorded on build aaaaaaaaaaaa/);
    fs.writeFileSync(other, JSON.stringify({ ...r, game: 'nope' }));
    const mixed = spawnSync('node', [path.join(ROOT, 'tools/lccgame.js'), 'replay', other, path.join(dir, files[0])], { encoding: 'utf8' });
    assert.strictEqual(mixed.status, 1);
    assert.match(mixed.stdout, /cannot build games\/nope[^]*^ok /m, 'the other files are still checked');
    for (const f of files) assert.strictEqual(fs.statSync(path.join(dir, f)).mode & 0o777, 0o600);
    // A restart finds them again.
    assert.deepStrictEqual(new Replays(dir).list.map(e => e.player.handle).sort(), ['ann', 'bob']);
  } finally { room.close(); }
});

test('a restart lists the same order, winners first, and deletes the worst place of the oldest race first', async () => {
  const dir = tmpDir(), { run } = await record({ seed: 7 }, [[2, 'j']]);
  const s = new Replays(dir, 25);
  for (const i of [1, 2]) for (let place = 11; place >= 1; place--) s.add(run, { at: `2026-12-25T12:00:0${i}.000Z`, build: 'b'.repeat(12), race: { mode: 'random', startDepth: 0, chassis: 0, mods: 0 }, who: { handle: `r${i}p${place}`, fp: null, id: place }, result: { place, outcome: 'quit', best: 10, ms: 5, turns: 1, kills: 0 } });
  const names = l => l.list.map(e => e.player.handle), live = names(s);
  assert.deepStrictEqual([live[0], live[10], live[11]], ['r2p1', 'r2p11', 'r1p1']);
  assert.deepStrictEqual(names(new Replays(dir, 25)), live);
  assert.deepStrictEqual(names(new Replays(dir, 13)), live.slice(0, 13));
  assert.strictEqual(fs.readdirSync(dir).length, 13);
});

test('only the newest replays are kept; damaged files are skipped, not fatal', async () => {
  const dir = tmpDir(), { run } = await record({ seed: 7 }, [[2, 'j']]);
  const add = (s, i) => s.add(run, { at: `2026-12-25T12:00:0${i}.000Z`, build: 'b'.repeat(12), race: { mode: 'random', startDepth: 0, chassis: 0, mods: 0 }, who: { handle: `p${i}`, fp: null, id: i }, result: { place: 1, outcome: 'quit', best: 10, ms: 5, turns: 1, kills: 0 } });
  const s = new Replays(dir, 3);
  for (let i = 0; i < 5; i++) add(s, i);
  assert.deepStrictEqual(s.list.map(e => e.player.handle), ['p4', 'p3', 'p2']);
  assert.strictEqual(fs.readdirSync(dir).length, 3);
  fs.writeFileSync(path.join(dir, '20261225T130000000Z-1-bad.json'), '{"version":1');
  const odd = JSON.parse(fs.readFileSync(path.join(dir, s.list[0].file), 'utf8'));
  odd.race.chassis = 7;                            // used to stop the server as soon as someone opened the list
  fs.writeFileSync(path.join(dir, '20261225T140000000Z-1-odd.json'), JSON.stringify(odd));
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'mine');
  const again = new Replays(dir, 4);
  assert.deepStrictEqual(again.list.map(e => e.player.handle), ['p4', 'p3']);
  assert.ok(fs.existsSync(path.join(dir, 'notes.txt')), 'other files are left alone');
  assert.strictEqual(add(new Replays(null, 0), 1), null, 'keep 0 saves nothing');
});

test('the lobby lists replays and plays one back at 1x, 2x, 4x and paused, to the recorded end', async () => {
  const room = new Room({ build: game, pollMs: 20, countdownMs: 0, endScreenMs: 0, autoStartMs: 0, seed: () => 7 });
  try {
    const a = room.join(conn('ann'));
    key(room, a, '\r');
    await until(() => a.game && a.game.stats().state === GAME.PLAY);
    a.game.setSpeed(20);
    key(room, a, 'o');
    await until(() => a.game.frame > 80);
    key(room, a, '\x03');
    await until(() => room.phase === 'lobby');
    const v = room.join(conn('vic'));
    key(room, v, '\t'); key(room, v, '\t'); key(room, v, '\t');
    await until(() => v.view === 'replays' && v.lobbyText && /\[1\].*ann/.test(v.lobbyText));
    for (const line of room.replayLines(v)) assert.ok(line.length <= 96, line);
    v.conn.out.length = 0;
    key(room, v, '1');
    assert.ok(v.show);
    const g = v.show.game, saved = room.replays.list[0].data;
    assert.ok(room.lobbyLines(a).some(l => l.includes(T.replaying)), 'others see what vic is doing');
    key(room, v, '4');
    assert.strictEqual(g.speed, 4);
    key(room, v, ' ');
    await until(() => g.sleepMs !== null);
    const f = g.frame;
    await wait(80);
    assert.strictEqual(g.frame, f, 'paused');
    assert.match(plain(v.conn.out.join('')), /PAUSED/);
    key(room, v, 'jjjj');                       // game keys do nothing to a replay
    key(room, v, ' ');
    g.setSpeed(50);
    await until(() => v.show.done);
    assert.strictEqual(memHash(g.mem), saved.hash, 'the viewer ends in the recorded state');
    assert.strictEqual(room.replays.list.length, 1, 'watching saves nothing');
    assert.match(plain(v.conn.out.join('')), /REPLAY ann/);
    key(room, v, 'b');
    assert.strictEqual(v.show, null);
    await until(() => v.lobbyText && v.lobbyText.includes('REPLAYS'));
    // A race on the same seed locks it; the viewer's own race ends the show.
    key(room, v, '1');
    assert.ok(v.show);
    v.ready = true; room.startRace();
    assert.ok(!v.show && v.game, 'the race takes over the terminal');
    a.view = 'replays';
    key(room, a, '1');
    assert.strictEqual(a.show, null, 'this seed is being raced');
  } finally { room.close(); }
});

test('keys on the end screen are not part of the run; a crashed or endless run has no replay', async () => {
  const { g, run } = await record({ seed: 3, startDepth: 1, chassis: 3, mods: 1 }, Array.from({ length: 400 }, () => [2, '....']), async g => { g.pushKeys('lll'); });
  assert.strictEqual(g.endState, GAME.DEAD);
  g.pushKeys('l'); await wait(60); g.stop();
  const later = g.takeReplay();
  assert.ok(later.events.every(([f]) => f <= later.frames), 'nothing after the end');
  assert.deepStrictEqual(verifyReplay(game, full(later)).problems, []);
  assert.strictEqual(later.hash, run.hash);
  const crash = await record({ seed: 7 }, [[2, 'j']]);
  crash.g.log.end = null; crash.g.crashed = true;
  assert.strictEqual(crash.g.takeReplay(), null);
  const long = await record({ seed: 7 }, [[2, 'j']]);
  long.g.log.size = 1e9;
  assert.strictEqual(long.g.takeReplay(), null);
});

test('a saved result says what the saved run shows, with its race setup', async () => {
  const room = new Room({ build: game, pollMs: 1000, countdownMs: 0, endScreenMs: 0, seed: () => 7 });
  try {
    const a = room.join(conn('ann'));
    room.sprint = true; a.vote = { chassis: 1, mods: 2 };
    key(room, a, '\r');
    await until(() => a.game && a.game.livePos);
    const take = a.game.takeReplay.bind(a.game);   // as if the frame that was cut off still played a turn
    a.game.takeReplay = () => { const run = take(); return { ...run, final: { ...run.final, turns: 37, kills: 2 } }; };
    key(room, a, '\x03');
    await until(() => room.phase === 'lobby');
    const [e] = room.replays.list;
    assert.deepStrictEqual([e.result.outcome, e.result.turns, e.result.kills], ['quit', 37, 2]);
    assert.deepStrictEqual(e.race, { mode: 'random', startDepth: 5, chassis: 1, mods: 2 });
  } finally { room.close(); }
});

test('the viewer: own look, pages, Esc, shrinking, leaving, and a race on the seed being watched', async () => {
  const room = new Room({ build: game, pollMs: 1000, countdownMs: 0, endScreenMs: 0, autoStartMs: 0, seed: () => 7 });
  try {
    const { run } = await record({ seed: 7 }, [[2, 'o'], [20, 'o']]);
    for (let i = 0; i < 12; i++) room.replays.add(run, { at: `2026-12-25T12:00:${10 + i}.000Z`, build: room.buildId, race: { mode: 'random', startDepth: 0, chassis: 0, mods: 0 }, who: { handle: `p${i}`, fp: null, id: 99 }, result: { place: 1, outcome: 'quit', best: 10, ms: 5, turns: 1, kills: 0 } });
    const v = room.join(conn('vic')), w = room.join(conn('wes'));
    v.glyphs = 'ascii'; v.view = w.view = 'replays';
    key(room, v, 'n');
    assert.strictEqual(v.page, 1);
    assert.match(room.replayLines(v).join('\n'), /page 2 of 2/);
    key(room, v, 'p'); key(room, v, 'p');
    assert.strictEqual(v.page, 1, 'pages wrap');
    v.conn.out.length = 0;
    key(room, v, '1');
    assert.strictEqual(v.show.entry, room.replays.list[9]);
    await until(() => v.show.game.frame > 3);
    assert.ok(!/[^\x00-\x7f]/.test(v.conn.out.join('')), 'drawn with the viewer\'s own symbols');
    let g = v.show.game;
    key(room, v, '\x1b');
    assert.ok(!v.show && g.stopped, 'Esc closes it');
    // A ready viewer whose window gets too small is not raced in it.
    v.ready = true; key(room, v, '1'); g = v.show.game;
    room.resize(v, 20, 60);
    assert.ok(!v.show && g.stopped && !v.ready);
    room.resize(v, 31, 100);
    // A race on the seed someone is watching ends the show for everyone.
    key(room, v, '1'); g = v.show.game;
    w.ready = true; room.startRace();
    assert.ok(w.game && !v.show && g.stopped, 'no replay of a seed being raced');
    room.stopGame(w, 'quit'); await until(() => { room.maybeEndRace(); return room.phase === 'lobby'; });
    v.view = 'replays'; key(room, v, '1'); g = v.show.game;
    room.leave(v);
    assert.ok(g.stopped, 'leaving stops the playback');
  } finally { room.close(); }
});
