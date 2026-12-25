#!/usr/bin/env node
'use strict';
// Re-records the whole-run replays of tests/recorded.test.json with the test bot.
// Run it after a change that moves the RNG stream or the balance, then read the diff:
//   node games/scrap/tests/tools/record.js            rewrite the file
//   node games/scrap/tests/tools/record.js --stats 40 only play 40 seeds and print outcomes

const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..', '..', '..');
const { build, resolveTarget } = require(path.join(ROOT, 'tools/lib/assemble'));
const { runHeadless } = require(path.join(ROOT, 'tools/lib/headless'));
const { parseKeys } = require(path.join(ROOT, 'tools/lib/keys'));
const { Bot, toScript } = require('./bot');

const OUT = path.join(__dirname, '..', 'recorded.test.json');
const target = resolveTarget(path.join(ROOT, 'games/scrap'));
const game = build(target.entry, { manifest: target.manifest, gameDir: target.gameDir, relax: true });
const D = game.defines;
const S = v => (v & 0x8000 ? v - 0x10000 : v);
const cells = (r, label, n = 1) => Array.from(r.mem.slice(game.symbols[label], game.symbols[label] + n), S);
const cell = (r, label) => cells(r, label)[0];
const SIZE = { rows: 30, cols: 100, maxSteps: 2e9 };

function play(clock, opts, frames = 5000) {
  const bot = new Bot(game, opts);
  const decide = bot.policy();
  let stopping = false;
  const r = runHeadless(game, {
    ...SIZE, clockStart: clock, frames, keepFrameScreens: false,
    policy: s => {
      const k = decide(s);
      if ((bot.over || (opts.until && opts.until(s, game))) && !stopping) { stopping = true; s.stopAfterFrame = s.frame + 1; }
      return k;
    },
  });
  return { clock, r, keys: bot.keys };
}

function search(what, opts, ok, frames) {
  for (let clock = 0; clock < 1000; clock++) {
    const run = play(clock, opts, frames);
    if (ok(run.r)) { console.log(`${what}: clock ${clock}, ${run.keys.length} frames`); return run; }
  }
  throw new Error(`no seed below 1000 gives: ${what}`);
}

// replays the recorded keys (plus `more`) and builds a scenario around the result
function scenario(name, run, { more = '', memory = [], screen = {}, frames = [], maxSteps } = {}) {
  const keys = [toScript(run.keys), more].filter(Boolean).join(' ');
  const r = runHeadless(game, { ...SIZE, batches: parseKeys(keys), clockStart: run.clock });
  const s = { name, clock: run.clock, keys, maxSteps: 2000000000, expect: { status: 'frames-complete', maxStepsPerFrame: 500000, memory: {}, screen } };
  for (const [label, n, want] of memory) {
    const v = cells(r, label, n);
    if (want !== undefined && JSON.stringify(v) !== JSON.stringify([].concat(want))) throw new Error(`${name}: ${label} = ${v}, wanted ${want}`);
    s.expect.memory[label] = n === 1 ? v[0] : v;
  }
  for (const text of [].concat(screen.contains || [])) if (!r.screen.includes(text)) throw new Error(`${name}: final screen lacks "${text}"\n${r.screen}`);
  for (const text of frames) {
    const f = r.frames.find(q => q.text && q.text.includes(text));
    if (!f) throw new Error(`${name}: no frame shows "${text}"`);
    (s.expect.frames = s.expect.frames || []).push({ frame: f.frame, screen: { contains: [text] } });
  }
  if (s.expect.frames) s.expect.frames.sort((a, b) => a.frame - b.frame);
  return s;
}

// the end screen's numbers, worked out here from the counters
function score(r, won) {
  const depths = 10 - cell(r, 'st_depth_best');
  const kills = cell(r, 'st_kills'), quiet = cell(r, 'st_quiet_floors'), turn = cell(r, 'st_turn');
  const delivered = won && cell(r, 'st_con_state') === D.CON_HELD;
  const total = depths * 100 + kills * 10 + quiet * 50 + (won ? 1000 + Math.max(0, 1500 - turn) : 0) + (delivered ? cell(r, 'st_con_bonus') : 0);
  const byType = cells(r, 'st_kill_types', D.KILL_TYPES), byDepth = cells(r, 'st_depth_turns', 11);
  const sum = a => a.reduce((x, y) => x + y, 0);
  if (sum(byType) !== kills || sum(byDepth) !== turn) throw new Error(`counters disagree: ${byType} / ${kills}, ${byDepth} / ${turn}`);
  const turns = byDepth.map((n, i) => `${i}:${n}`).filter((_, i) => byDepth[i]).reverse();
  const lines = [
    `FINAL SCORE:            ${total}`,
    'by depth: ' + turns.slice(0, 5).join(' '),
    turns.slice(5).join(' '),
    `Parts: picked up ${cell(r, 'st_stat_salvaged')}, lost ${cell(r, 'st_stat_lost')}, recycled ${cell(r, 'st_stat_recycled')}, absorbed ${cell(r, 'st_soaked')}`,
    `${depths} depths x 100 + ${kills} kills x 10`,
  ];
  lines.push(`+${cell(r, 'st_con_bonus')}: ${delivered ? 'delivered' : 'not delivered'}`);
  if (quiet) lines.push(`+ ${quiet} quiet floors x 50`);
  return lines.filter(Boolean);
}

function record() {
  const won = r => cell(r, 'st_game_state') === D.GAME_WON;
  const seedText = run => `Seed ${run.clock.toString(16).toUpperCase().padStart(4, '0')}`;
  const switches = r => [0, 1, 2, 3].map(i => cells(r, 'st_fixtures', 16).slice(i * 4, i * 4 + 4)).filter(f => f[2] === D.FX_SWITCH).map(f => f[3]);
  const out = [];
  const byGate = search('win through the gate switches', { goal: 'switches' }, r => won(r) && switches(r).every(c => c === 0) && cell(r, 'st_con_state') === D.CON_HELD);
  out.push(scenario('recorded win through the gate switches: climbs 10 -> surface, throws both depth-1 switches and leaves', byGate, {
    more: '_3',
    memory: [['st_game_state', 1, 3], ['st_depth_best', 1, 0], ['st_hatch', 1, 0], ['st_kills', 1], ['st_turn', 1], ['st_core_hp', 1], ['st_fixtures', 16]],
    screen: { contains: ['SURFACE REACHED!', 'Shallowest Depth:       Surface', seedText(byGate), ...score(byGate.r, true)], notContains: ['Depth 0'] },
    frames: ['Core online. Depth 10.', 'Watcher destroyed. Drops ', 'Gate switch thrown. 1 more to unseal hatch.', 'Surface hatch unsealed! Climb < to escape!'],
  }));
  const byWarden = search('win through the Hatch Warden', { goal: 'warden' }, r => won(r) && switches(r).every(c => c === 1));
  out.push(scenario('recorded win through the Hatch Warden: destroying it unseals the hatch with both switches untouched', byWarden, {
    more: '_3',
    memory: [['st_game_state', 1, 3], ['st_depth_best', 1, 0], ['st_hatch', 1, 0], ['st_kills', 1], ['st_turn', 1], ['st_core_hp', 1], ['st_quiet_floors', 1]],
    screen: { contains: ['SURFACE REACHED!', seedText(byWarden), ...score(byWarden.r, true)] },
    frames: ['Hatch Warden destroyed', 'Surface hatch unsealed! Climb < to escape!'],
  }));
  out.push(scenario('after a win, play again starts a clean game at depth 10', byWarden, {
    more: '_12 a _ a _2',
    memory: [['st_game_state', 1, 1], ['st_depth', 1, 10], ['st_depth_best', 1, 10], ['st_turn', 1, 0], ['st_kills', 1, 0], ['st_core_hp', 1, 40],
      ['st_slots', 32, [1, 20, 0, 0, 1, 20, 0, 0, 9, 15, 0, 0, 13, 12, 0, 0, 12, 15, 0, 0, ...Array(12).fill(0)]], ['st_inv', 16, Array(16).fill(0)],
      ['st_stat_salvaged', 1, 0], ['st_stat_lost', 1, 0], ['st_stat_recycled', 1, 0]],
    screen: { contains: ['Depth 10  Turn 0'] },
  }));
  const kiln = search('death to the Kiln Warden', { goal: 'kiln' }, r => cell(r, 'st_game_state') === D.GAME_DEAD && cell(r, 'st_death_cause') === D.EN_KILN && cell(r, 'st_stat_recycled') > 0);
  const died = [['st_game_state', 1, 2], ['st_core_hp', 1, 0], ['st_depth', 1, 6], ['st_depth_best', 1, 6], ['st_death_cause', 1, 10], ['st_kills', 1], ['st_turn', 1],
    ['st_quiet_floors', 1], ['st_soaked', 1], ['st_kill_types', 12], ['st_depth_turns', 11]];
  out.push(scenario('recorded death in the Kiln Warden\'s strike zones on depth 6: cause, counters and score terms', kiln, {
    more: '_3', memory: died,
    screen: { contains: ['CORE DESTROYED', 'Destroyed by: Kiln Warden at Depth 6', 'RUN SUMMARY', ...score(kiln.r, false),
      'Press any key to play again  |  L loadout  |  Q to quit'], notContains: ['FINAL LOADOUT'] },
    frames: ['Kiln Warden locks a strike! Get off the red tiles!', 'Kiln Warden hits'],
  }));
  out.push(scenario('end screen: l shows the final loadout', kiln, {
    more: '_12 l _2', memory: died.slice(0, 2),
    screen: { contains: ['FINAL LOADOUT', 'Destroyed by: Kiln Warden at Depth 6'], notContains: ['RUN SUMMARY', 'FINAL SCORE'] },
  }));
  out.push(scenario('end screen: l again returns to the summary', kiln, {
    more: '_12 l _2 l _2', memory: died.slice(0, 2),
    screen: { contains: ['RUN SUMMARY', ...score(kiln.r, false)], notContains: ['FINAL LOADOUT'] },
  }));
  const text = JSON.stringify({ comment: 'Generated by tests/tools/record.js (bot runs, no pokes); do not edit by hand.', scenarios: out }, null, 2);
  fs.writeFileSync(OUT, text + '\n');
  console.log(`wrote ${path.relative(process.cwd(), OUT)}: ${out.length} scenarios`);
}

function stats(n) {
  const hist = {};
  for (let clock = 0; clock < n; clock++) {
    const { r } = play(clock, {});
    const g = cell(r, 'st_game_state');
    const o = g === D.GAME_WON ? 'won' : g === D.GAME_DEAD ? `died at depth ${String(cell(r, 'st_depth')).padStart(2)}` : `${r.status} at depth ${cell(r, 'st_depth')}`;
    hist[o] = (hist[o] || 0) + 1;
  }
  for (const k of Object.keys(hist).sort()) console.log(`${k}: ${hist[k]}`);
}

module.exports = { game, play, search, scenario };
if (require.main === module) {
  const i = process.argv.indexOf('--stats');
  if (i > 0) stats(parseInt(process.argv[i + 1], 10) || 40);
  else record();
}
