'use strict';
// The title screen's seed entry ('s') belongs to single player: in a versus race the server's seed
// stands, the title shows it in hex, and 's' starts the game like any other key.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const VTerm = require(path.join(__dirname, '..', '..', 'tools/lib/vterm'));
const { buildGame } = require('../server');
const { RaceGame, GAME } = require('../vm');

const game = buildGame();
const SEED = 0xBEEF;
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await wait(20); }
  throw new Error('timed out waiting for condition');
}

test('in a race, the title shows the race seed in hex and s starts the game with that seed', async () => {
  const vt = new VTerm(31, 100);
  let title = null, playing = false;
  const g = new RaceGame({ build: game, seed: SEED, race: true, rows: 31, cols: 100, onOutput: s => vt.write(s), onExit() {},
    onPresent() {
      const state = g.peek('st_game_state');
      if (state === GAME.TITLE && title === null) title = vt.grid.map(r => r.join('')).join('\n');
      if (state === GAME.PLAY) { playing = true; g.stop(); }
    } });
  g.start();
  g.keyQueue.length = 0;              // instead of the server's start key, the player presses s
  g.pushKeys('s');
  try { await until(() => playing, 15000); } finally { g.stop(); }
  assert.match(title, /Seed BEEF/);
  assert.doesNotMatch(title, /set seed/);
  assert.strictEqual(g.peek('st_seed') & 0xFFFF, SEED);
});
