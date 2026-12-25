'use strict';
// Saved race replays (format and check: tools/lib/replay.js): one JSON file per racer per race under
// --data-dir/replays/, newest `keep` kept. Without a directory they live in memory only.
// The files hold handles and a hash of a ranked player's key fingerprint, never the fingerprint itself.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { VERSION, replayProblem } = require(path.join(__dirname, '..', 'tools/lib/replay'));
const { better } = require('./store');

const KEEP = 500;                     // replay files kept by default
const FULL_DEPTH = 10;                 // the game's START_DEPTH (games/scrap/src/defs.ap)
const KEEP_MEMORY = 40;               // without a directory
const NAME = /^\d{8}T\d{9}Z-\d+-[\w-]+\.json$/;   // sorts by time: 20261225T120000000Z-1-ann.json

// File names oldest race first, and in a race the winner last, as add() is called: the list starts with the newest winner.
const older = (a, b) => (a.slice(0, 19) < b.slice(0, 19) ? -1 : a.slice(0, 19) > b.slice(0, 19) ? 1 : parseInt(b.slice(20), 10) - parseInt(a.slice(20), 10));
const playerKey = fp => (fp ? crypto.createHash('sha256').update(`scrapcore-replay:${fp}`).digest('hex').slice(0, 24) : null);
// Runs that can be compared: same build, floors and rules.
const course = r => [r.build, r.seed, r.race.startDepth || 0, r.race.chassis || 0, r.race.mods || 0].join(':');

class Replays {
  constructor(dir, keep = KEEP) {
    this.dir = dir || null;
    this.keep = this.dir ? keep : Math.min(keep, KEEP_MEMORY);
    this.list = [];                   // newest first: { file, at, build, course, seed, race, player, result, guest, data (memory only) }
    if (this.dir && keep) this.scan();
  }

  scan() {
    let names = [];
    try { names = fs.readdirSync(this.dir).filter(n => NAME.test(n)).sort(older); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    for (const n of names.slice(0, -this.keep)) try { fs.unlinkSync(path.join(this.dir, n)); } catch (_) { /* already gone */ }
    for (const n of names.slice(-this.keep)) {
      const r = this.readFile(n);
      if (r) this.list.unshift(this.entry(r, n));
    }
  }

  readFile(name) {
    let r = null, why = 'not JSON';
    try { r = JSON.parse(fs.readFileSync(path.join(this.dir, name), 'utf8')); why = replayProblem(r); } catch (e) { if (e.code) why = e.code; }
    if (!why) return r;
    console.error(`[versus] replay ${name} is not usable (${why})`);
    return null;
  }

  entry(r, file, extra) {
    return { file, at: r.at, build: r.build, course: course(r), seed: r.seed, race: r.race, player: r.player, result: r.result, guest: null, ...extra };
  }

  // Save one racer's run. run: RaceGame.takeReplay(); who: { handle, fp, id (this connection, for a guest's own best) }.
  add(run, { at, build, race, who, result }) {
    if (!this.keep) return null;
    const r = { version: VERSION, game: 'scrap', build, at, seed: run.seed, race, pokes: run.pokes, player: { handle: who.handle, key: playerKey(who.fp) }, result,
      end: run.end, frames: run.frames, final: run.final, hash: run.hash, splits: run.splits, events: run.events, track: run.track };
    const file = `${at.replace(/[-:.]/g, '')}-${result.place}-${who.handle}.json`;
    if (this.dir) {
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      const tmp = path.join(this.dir, `.${file}.tmp`);
      fs.writeFileSync(tmp, JSON.stringify(r) + '\n', { mode: 0o600 });
      fs.renameSync(tmp, path.join(this.dir, file));
    }
    const e = this.entry(r, file, { guest: who.fp ? null : who.id, ...(this.dir ? {} : { data: r }) });
    this.list.unshift(e);
    for (const old of this.list.splice(this.keep)) {
      if (this.dir) try { fs.unlinkSync(path.join(this.dir, old.file)); } catch (_) { /* already gone */ }
    }
    return e;
  }

  // The whole replay behind a list entry, or null when its file is gone or damaged.
  load(e) { return e.data || this.readFile(e.file); }

  // This player's best earlier run on the same course (board order) that climbed at least one floor,
  // or null. A guest's runs count only while the same connection lasts.
  best(where, { fp, id }) {
    const key = playerKey(fp), at = course(where);
    const mine = this.list.filter(e => e.course === at && e.result.best < (e.race.startDepth || FULL_DEPTH) && (key ? e.player.key === key : e.guest !== null && e.guest === id));
    return mine.sort((a, b) => better({ ...a.result }, { ...b.result }))[0] || null;
  }
}

module.exports = { Replays, KEEP };
