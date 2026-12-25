'use strict';
// Race replays: a run is fully decided by the build, the seed, the cells poked before the first
// instruction and which keys the game read in which frame, so that is all a replay stores.
// The versus server records them (server/vm.js) and plays them back; this file checks one
// against the headless runner: same final stats, memory and path, or a list of what differs.
//
// { version, game, build (buildId), at (ISO time), seed, race: { mode, startDepth, chassis, mods }, pokes: { label: word },
//   player: { handle, key (hash of a verified SSH key's fingerprint, or null) },
//   result: { place, outcome, best, ms, turns, kills },
//   end: 'frame' | 'halt', frames (the frame the run ended in), final: { state, depth, best, core, turns, kills },
//   hash (sha256 of all memory then), splits: [{ depth, ms }],
//   events: [[frame, keys]], track: [[frame, ms, depth, route, x, y]] (one entry per change of place) }

const crypto = require('crypto');
const { runHeadless, toSigned } = require('./headless');

const VERSION = 1;
const FINAL = { state: 'st_game_state', depth: 'st_depth', best: 'st_depth_best', core: 'st_core_hp', turns: 'st_turn', kills: 'st_kills' };
const PLACE = ['st_depth', 'st_route', 'st_px', 'st_py'];
const PLAYING = 1, DEAD = 2, WON = 3;   // GAME_* (games/scrap/src/defs.ap)
const MODES = ['random', 'daily', 'rematch', 'custom'], OUTCOMES = ['won', 'dead', 'quit', 'left', 'crashed'];
const MAX_FRAME = 20 * 3600 * 24;     // a day of frames

// Identifies the game build: replays and daily boards never cross builds.
const buildId = build => crypto.createHash('sha256').update(Buffer.from(build.bytes)).digest('hex').slice(0, 12);
const memHash = mem => crypto.createHash('sha256').update(Buffer.from(mem.buffer, mem.byteOffset, mem.byteLength)).digest('hex');

const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const ordered = list => list.every((e, i) => !i || e[0] > list[i - 1][0]);

// Why a parsed file is not a replay this version can use, or null when it is one. Files come from anywhere:
// everything the lobby or the command line prints or looks up is checked here.
function replayProblem(r) {
  if (!isObject(r)) return 'not a replay';
  if (r.version !== VERSION) return `replay version ${r.version}, this tool reads ${VERSION}`;
  if (typeof r.game !== 'string' || !/^[\w-]+$/.test(r.game) || !/^[0-9a-f]{12}$/.test(r.build)) return 'no game or build';
  if (typeof r.at !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(r.at)) return 'no time';
  if (!int(r.seed, 0, 0xFFFF) || !int(r.frames, 0, MAX_FRAME) || !['frame', 'halt'].includes(r.end)) return 'bad seed, frames or end';
  if (!isObject(r.race) || !MODES.includes(r.race.mode) || !int(r.race.startDepth, 0, 10) || !int(r.race.chassis, 0, 3) || !int(r.race.mods, 0, 31)) return 'bad race';
  if (!isObject(r.player) || !/^[\w-]{1,12}$/.test(r.player.handle) || (r.player.key !== null && !/^[0-9a-f]{24}$/.test(r.player.key))) return 'bad player';
  if (!isObject(r.result) || !OUTCOMES.includes(r.result.outcome) || !int(r.result.place, 1, 99)) return 'bad result';
  if (!['best', 'ms', 'turns', 'kills'].every(k => int(r.result[k], 0, 1e9))) return 'bad result';
  if (!isObject(r.pokes) || !Object.values(r.pokes).every(v => int(v, 0, 0xFFFF))) return 'bad pokes';
  if (!isObject(r.final) || typeof r.hash !== 'string') return 'bad final state';
  if (!Array.isArray(r.splits) || !r.splits.every(s => isObject(s) && int(s.depth, 0, 99) && int(s.ms, 0, 1e9))) return 'bad splits';
  if (!Array.isArray(r.events) || !r.events.every(e => Array.isArray(e) && int(e[0], 0, r.frames) && typeof e[1] === 'string') || !ordered(r.events)) return 'bad events';
  if (!Array.isArray(r.track) || !r.track.every(e => Array.isArray(e) && e.length === 6 && e.every(v => int(v, 0, 1e9))) || !ordered(r.track)) return 'bad track';
  return null;
}

// Run a replay headless and compare. Returns { ok, problems: [string], track, final, status, steps }.
function verifyReplay(build, r) {
  const bad = replayProblem(r);
  if (bad) return { ok: false, problems: [bad], track: [] };
  if (r.build !== buildId(build)) return { ok: false, problems: [`recorded on build ${r.build}, this is build ${buildId(build)}`], track: [] };
  const missing = [...Object.keys(r.pokes), ...PLACE, ...Object.values(FINAL)].find(k => !Object.prototype.hasOwnProperty.call(build.symbols, k));
  if (missing) return { ok: false, problems: [`no label ${missing}`], track: [] };
  const word = (mem, k) => toSigned(mem[build.symbols[k]]);
  const track = [];
  let last = '';
  const note = (mem, frame) => {       // the state at the end of `frame`
    if (word(mem, FINAL.state) !== PLAYING) return;
    const at = PLACE.map(k => word(mem, k));
    if (String(at) !== last) { last = String(at); track.push([frame, ...at]); }
  };
  const keys = new Map(r.events);
  const run = runHeadless(build, {
    seed: r.seed, pokes: { 0: r.pokes }, frames: r.frames + 1, maxSteps: Infinity, keepFrames: false,
    policy: s => { if (s.frame) note(s.interp.mem, s.frame - 1); return keys.get(s.frame); },
  });
  if (run.status === 'frames-complete') note(run.mem, run.frame);
  const final = Object.fromEntries(Object.entries(FINAL).map(([k, label]) => [k, word(run.mem, label)]));
  const problems = [];
  const want = r.end === 'halt' ? 'halted' : 'frames-complete';
  if (run.status !== want || run.frame !== r.frames) problems.push(`the run should end in frame ${r.frames} (${want}); it ended in frame ${run.frame} (${run.status}${run.detail ? `: ${run.detail}` : ''})`);
  for (const k of Object.keys(FINAL)) if (final[k] !== r.final[k]) problems.push(`${k}: recorded ${r.final[k]}, replayed ${final[k]}`);
  // The result line, as far as the game can tell (times are the server's clock).
  for (const k of ['best', 'turns', 'kills']) if (r.result[k] !== final[k]) problems.push(`result ${k}: recorded ${r.result[k]}, replayed ${final[k]}`);
  const over = { won: WON, dead: DEAD }[r.result.outcome];
  if (over && final.state !== over) problems.push(`result: recorded "${r.result.outcome}", but the run did not end that way`);
  const recorded = r.track.map(([frame, , ...at]) => [frame, ...at]);
  const off = Math.max(recorded.length, track.length) ? Array.from({ length: Math.max(recorded.length, track.length) }, (_, i) => i).find(i => String(recorded[i]) !== String(track[i])) : undefined;
  if (off !== undefined) problems.push(`path step ${off}: recorded ${recorded[off] || 'nothing'}, replayed ${track[off] || 'nothing'} [frame,depth,route,x,y]`);
  if (memHash(run.mem) !== r.hash) problems.push('final memory differs');
  return { ok: !problems.length, problems, track, final, status: run.status, steps: run.steps };
}

module.exports = { VERSION, buildId, memHash, replayProblem, verifyReplay };
