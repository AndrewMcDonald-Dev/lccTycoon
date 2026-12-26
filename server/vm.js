'use strict';
// One SCRAPCORE run for one network player: the LCC+ interpreter in real time,
// with every terminal side effect sent to `onOutput` (an SSH channel) instead of
// the server's own stdin/stdout. Many of these share one Node process.

const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const { VENDOR } = require(path.join(ROOT, 'tools/lib/assemble'));
const InterpreterPlus = require(path.join(VENDOR, 'src', 'plus', 'interpreterplus.js'));
const { TRAP_HALT } = require(path.join(VENDOR, 'src', 'core', 'constants.js'));
const { fastRun } = require(path.join(ROOT, 'tools/lib/fastcore'));
const display = require(path.join(ROOT, 'tools/lib/display'));
const far = require(path.join(ROOT, 'tools/lib/farops'));
const { memHash } = require(path.join(ROOT, 'tools/lib/replay'));

const BATCH = 20000;
const RECORD = 16;                    // PART_SIZE and ETYPE_SIZE words (games/scrap/src/defs.ap)
const P_NAME = 1, ET_NAME = 0;
const NUM_SLOTS = 8, SLOT_SIZE = 4;
const ETYPE_COUNT = 11;
const MAX_KEYS = 64;                  // typed keys waiting for the game; older ones are dropped
const MAX_LOG = 100000;               // recorded keys or path steps; a longer run is not saved
const GAME = { TITLE: 0, PLAY: 1, DEAD: 2, WON: 3 };

// Movement key schemes a player picks in the lobby. The game only knows vi-keys, so a
// scheme's keys are translated as the game reads them (nbain), by the game's mode right
// then: `dir` in map, look and close-door modes (moves, runs, look cursor, door direction),
// `map` in map mode only (commands whose key a move took, moved to keys the game leaves unused).
// Menus (equip 1-4, slots 1-8, deck 1-2, quit y/n, ...) always get the keys as typed,
// and vi-keys and arrows still work in every scheme.
const KEY_SCHEMES = {
  vi: null,
  wasd: {
    dir: { w: 'k', a: 'h', s: 'j', d: 'l', q: 'y', e: 'u', z: 'b', c: 'n', W: 'K', A: 'H', S: 'J', D: 'L' },
    map: { i: 'e', v: 'a', p: 'w', Z: 'z', C: 'c' },   // equip, use, hold fire, rest, close door
  },
  numpad: {
    dir: { 7: 'y', 8: 'k', 9: 'u', 4: 'h', 5: '.', 6: 'l', 1: 'b', 2: 'j', 3: 'n' },
    map: {},
  },
};
const SCHEMES = Object.keys(KEY_SCHEMES);

class RaceGame extends InterpreterPlus {
  // opts: { build, seed, race, startDepth (sprint: start shallower; 0/none: the game's own), chassis (st_chassis 0-3), mods (st_mods bits), colorMode, glyphs, palette, rows, cols, onOutput(str), onExit(reason, detail), onPresent(blockAddr),
  //         startedAt (the race's start on the performance.now() clock, shared by every racer; default: now),
  //         keys ('vi' | 'wasd' | 'numpad': the player's movement keys, default vi),
  //         rivals() -> [{ depth, route, x, y }] (live rival positions, drawn as ghosts on this racer's screen),
  //         pb (a saved replay of this racer's best run on this course: its path is drawn as a second kind of ghost),
  //         replay (a saved replay: its keys instead of the player's, at `speed`; see setSpeed) }
  constructor(opts) {
    super();
    this.opts = opts;
    this.sym = opts.build.symbols;
    this.style = display.resolveStyle(opts);   // { colorMode, glyphs, palette }: only how this player's terminal shows the game
    this.termRows = opts.rows || 31;
    this.termCols = opts.cols || 100;
    this.translator = display.createAnsiTranslator(this.style);
    this._write = m => { if (!this.draining) this.opts.onOutput(this.translator.translate(String(m))); };
    this.prevCells = new display.DrawnCells();
    this.repaints = 0;                // times the whole terminal was redrawn (whatever else was on it is gone)
    this.nonBlockingInput = true;
    this.seedServed = false;
    this.stopped = false;
    this.timer = null;
    this.generateStats = false;
    this.endState = null;             // GAME.DEAD / GAME.WON once seen, with the time and stats then
    this.endAt = 0;
    this.endStats = null;
    this.endChronicle = null;
    this.startedAt = 0;
    this.splits = [];                 // [{ depth, ms }] each time a new depth is reached
    this.lastDepth = null;
    this.livePos = null;              // { depth, route, x, y } as of this racer's last frame in play (what rivals see)
    this.ghostCopy = null;            // the last frame with ghosts stamped on (ghostBuf), or null
    this.ghostBuf = null;             // reused per racer for the stamped copy
    this.pbStep = 0;                  // where the best run's path has got to (see pbPos)
    this.ghostFailed = false;         // a ghost error is logged once per racer, not every frame
    const d = this.opts.build.defines;
    this.ghostDefs = d && ['VIEW_ROW', 'VIEW_COL', 'MAP_W', 'MAP_H', 'MAP_SHIFT', 'FOV_KNOWN', 'RK_SHIFT', 'MODE_MAP', 'BAND_SLAG_MIN', 'BAND_CONDUIT_MIN', 'FG_GRAY', 'FG_MAGENTA']
      .every(k => Number.isInteger(d[k])) && ['ren_tbl_slag', 'ren_tbl_conduit', 'ren_tbl_intake', 'st_fov', 'st_rmap', 'st_mode', 'st_px', 'st_py', 'st_route'].every(k => this.sym[k] != null) ? d : null;
    this.keyScheme = KEY_SCHEMES[opts.keys] || null;
    this.keyModes = d && ['MODE_MAP', 'MODE_LOOK', 'MODE_CLOSE'].every(k => Number.isInteger(d[k])) && this.sym.st_mode != null
      ? { map: d.MODE_MAP, dir: [d.MODE_MAP, d.MODE_LOOK, d.MODE_CLOSE] } : null;
    this.inbox = [];                  // keys typed since the frame began: the game gets them at the next frame boundary
    this.frame = 0;                   // frame boundaries (sleeps) so far, counted as tools/lib/headless.js does
    this.log = opts.replay ? null : { events: [], track: [], size: 0, end: null };   // what takeReplay() saves
    this.replayKeys = opts.replay ? new Map(opts.replay.events) : null;
    this.speed = 1;                   // playback speed, 0: paused
    this.replayDone = false;
    this.sleepMs = null;              // the sleep under way, or null while a frame runs
    this.crashed = false;
    this.draining = false;            // finishing the current frame after the run was stopped (see takeReplay)
    this.keyEsc = 0;                  // where the last key read sits in an escape sequence (see mapKey)
  }

  start() {
    this.loadExecutableBuffer(Buffer.from(this.opts.build.bytes), 'p');
    this.spInitial = this.r[6];
    // Splits, the finish (endAt) and race times are all on the one monotonic performance.now() clock,
    // from the race's own start, so one racer's VM loading after another's never shifts its times.
    this.startedAt = this.opts.startedAt ?? performance.now();
    this.pokes = this.opts.replay ? this.opts.replay.pokes : this.startPokes();
    for (const [name, value] of Object.entries(this.pokes)) this.mem[this.sym[name]] = value;
    if (this.replayKeys) this.deliver();
    else this.keyQueue.push(' ');     // skip the title screen: everyone starts together
    this.resume();
  }

  // The cells set before the first instruction (a replay sets the same ones).
  startPokes() {
    const { race, startDepth, chassis, mods } = this.opts, out = {};
    if (race) out.st_race = 1;
    if (startDepth && this.sym.st_race_depth != null) out.st_race_depth = startDepth;   // sprint
    if (chassis) out.st_chassis = chassis;
    if (mods) out.st_mods = mods;
    if (Object.keys(out).length && this.sym.st_dirty != null) out.st_dirty = 1;
    return out;
  }

  // ---- memory ---------------------------------------------------------------
  peek(name) {
    const v = this.mem[this.sym[name]];
    return v & 0x8000 ? v - 0x10000 : v;
  }
  poke(name, value) {
    this.mem[this.sym[name]] = value & 0xFFFF;
    if (this.sym.st_dirty !== undefined) this.mem[this.sym.st_dirty] = 1;
  }
  // A string in memory: .string (a char per word) or .pstring (two, the first in the high byte).
  str(addr, max = 40) {
    let s = '';
    for (let a = addr & 0xFFFF; s.length < max; a = (a + 1) & 0xFFFF) {
      const word = this.mem[a], codes = word > 0xFF ? [word >> 8, word & 0xFF] : [word];
      for (const c of codes) {
        if (!c) return s;
        s += c >= 32 && c < 127 ? String.fromCharCode(c) : '?';
      }
    }
    return s.slice(0, max);
  }
  partName(id) { return id >= 1 && id <= this.opts.build.defines.PART_COUNT ? this.str(this.mem[this.sym.prt_catalog + (id - 1) * RECORD + P_NAME]) : null; }
  killerName(cause) {
    const d = this.opts.build.defines;
    return this.robotName(cause) || { [d.CAUSE_CANISTER]: 'Explosive canister', [d.CAUSE_CONDUIT]: 'Live conduit' }[cause] || null;
  }
  robotName(type) { return type >= 1 && type <= ETYPE_COUNT ? this.str(this.mem[this.sym.act_types + (type - 1) * RECORD + ET_NAME]) : null; }

  // What the post-race chronicle shows for this run, read from game memory.
  chronicle() {
    const loadout = [];
    for (let i = 0; i < NUM_SLOTS; i++) {
      const name = this.partName(this.mem[this.sym.st_slots + i * SLOT_SIZE]);
      if (name) loadout.push(name);
    }
    return {
      loadout,
      cause: this.peek('st_game_state') === GAME.DEAD ? this.killerName(this.peek('st_death_cause')) : null,
      salvaged: this.peek('st_stat_salvaged'),
      lost: this.peek('st_stat_lost'),
      recycled: this.peek('st_stat_recycled'),
      kills: this.peek('st_kills'),
      turns: this.peek('st_turn'),
      splits: this.splits.slice(),
    };
  }

  stats() {
    return {
      state: this.peek('st_game_state'),
      depth: this.peek('st_depth'),
      best: this.peek('st_depth_best'),
      core: this.peek('st_core_hp'),
      turns: this.peek('st_turn'),
      kills: this.peek('st_kills'),
    };
  }

  // ---- input / screen -------------------------------------------------------
  // Typed keys wait for the next frame boundary, so which frame the game reads a key in never
  // depends on how the host paced the instructions, and a replay can hand it over in the same frame.
  pushKeys(chunk) {
    if (this.replayKeys) return;
    for (const ch of chunk) this.inbox.push(ch === '\r' || ch === '\n' ? '\n' : ch);
    const over = this.keyQueue.length + this.inbox.length - MAX_KEYS;
    if (over > 0) this.inbox.unshift(...this.keyQueue.splice(0).concat(this.inbox.splice(0)).slice(over));
  }

  // The start of a frame: hand over the keys that came in during the last one (or the replay's).
  deliver() {
    if (this.replayKeys) { for (const ch of this.replayKeys.get(this.frame) || '') this.keyQueue.push(ch); return; }
    if (this.inbox.length) this.keyQueue.push(...this.inbox.splice(0));
  }

  // nbain: the next key, translated for this player's key scheme.
  executeNonBlockingAsciiInput() {
    if (!this.keyQueue.length) { this.keyEsc = 0; this.r[this.dr] = 0; return; }
    const code = this.mapKey(this.keyQueue.shift()).charCodeAt(0);
    this.r[this.dr] = code;
    this.logKey(String.fromCharCode(code));
  }

  // ---- replay log -------------------------------------------------------------
  // Keys as the game read them, by frame, and every change of place at a frame boundary.
  logKey(ch) {
    const log = this.log;
    if (!log || log.end || ++log.size > MAX_LOG) return;
    const last = log.events[log.events.length - 1];
    if (last && last[0] === this.frame) last[1] += ch;
    else log.events.push([this.frame, ch]);
  }

  logFrame() {
    const log = this.log;
    if (!log || log.end) return;
    const state = this.peek('st_game_state');
    if (state === GAME.DEAD || state === GAME.WON) { this.logEnd('frame'); return; }
    if (state !== GAME.PLAY) return;
    const at = [this.peek('st_depth'), this.peek('st_route'), this.peek('st_px'), this.peek('st_py')];
    const last = log.track[log.track.length - 1];
    if (last && at.every((v, i) => v === last[i + 2])) return;
    if (++log.size <= MAX_LOG) log.track.push([this.frame, Math.max(0, Math.round(performance.now() - this.startedAt)), ...at]);
  }

  // The run ends here for the replay: at a frame boundary, or where the game halted.
  logEnd(end) {
    this.log.end = { end, frames: this.frame, final: this.stats(), hash: memHash(this.mem) };
  }

  // What this run did, as tools/lib/replay.js describes it (the room adds who, when and the result), or null
  // when it cannot be replayed (a crash, or a run too long to keep). Called once the run is over; a run
  // stopped in the middle of a frame first finishes that frame, unseen, so it ends on a boundary.
  takeReplay() {
    const log = this.log;
    if (!log) return null;
    if (!log.end && !this.crashed) {
      if (this.sleepMs !== null) this.logEnd('frame');
      else {
        this.draining = true;
        this.stopped = false;
        this.running = true;
        try { for (let n = 0; n < 200 && this.running; n++) fastRun(this, BATCH); } catch (_) { /* a crash: no end, no replay */ }
        this.stop();
      }
    }
    if (log.size > MAX_LOG) { console.error('[versus] a run was too long to save as a replay'); return null; }
    if (!log.end) return null;
    return { seed: this.opts.seed & 0xFFFF, pokes: this.pokes, ...log.end, splits: this.splits.map(s => ({ ...s })), events: log.events, track: log.track };
  }

  // Bytes of an escape sequence (arrows, Shift+arrows, function keys: ply_esc_seq in player.ap) are never translated;
  // the byte after a lone ESC is a key of its own (the game reads it as Esc + that key).
  // An empty read ends a sequence, as it does for the game.
  mapKey(ch) {
    const esc = this.keyEsc;
    this.keyEsc = 0;
    if (ch === '\x1b') { this.keyEsc = 1; return ch; }
    if (esc === 1 && (ch === '[' || ch === 'O')) { this.keyEsc = ch === '[' ? 4 : 3; return ch; }
    if (esc === 3) return ch;                                           // ESC O x: the last byte
    if (esc === 4 && ch === '[') { this.keyEsc = 3; return ch; }        // ESC [ [ x: Linux console F1-F5
    if (esc === 2 || esc === 4) { if (ch < '@' || ch > '~') this.keyEsc = 2; return ch; }
    const km = this.keyScheme, modes = this.keyModes;
    if (!km || !modes || this.peek('st_game_state') !== GAME.PLAY) return ch;
    const mode = this.peek('st_mode');
    if (mode === modes.map && km.map[ch]) return km.map[ch];
    if (modes.dir.includes(mode) && km.dir[ch]) return km.dir[ch];
    return ch;
  }

  // Repaint everything (after a resize or when the server drew over the screen).
  repaint(rows, cols) {
    if (rows) this.termRows = rows;
    if (cols) this.termCols = cols;
    this.prevCells.clear();
    this.repaints++;
    let out = display.fillCanvasAnsi(this.termRows, this.termCols, this.style);
    if (this.lastBlockAddr != null) {
      // Between frames the game may be mid-update (even mid-climb, with the old floor's st_fov), so
      // ghosts are never composed here: the last presented frame with ghosts is reused as it was.
      try { out += this.ghostCopy && this.fits(display.readBlock(this.ghostCopy, 0)) ? display.presentToAnsi(this.ghostCopy, 0, this.prevCells, this.style)
        : display.presentToAnsi(this.mem, this.lastBlockAddr, this.prevCells, this.style); } catch (_) { /* mid-update */ }
    }
    this.opts.onOutput(out);
  }

  // At a present (a complete frame): note where this racer is for its rivals, and return the frame
  // as ANSI with rival ghosts stamped on a copy (game memory is never changed). A ghost error only
  // costs the ghosts, never the racer's game.
  presentFrame(addr) {
    const d = this.ghostDefs;
    this.livePos = d && this.peek('st_game_state') === GAME.PLAY ? { depth: this.peek('st_depth'), route: this.peek('st_route'), x: this.peek('st_px'), y: this.peek('st_py') } : null;
    let g = null;
    try { g = this.ghostFrame(addr); } catch (e) {
      if (!this.ghostFailed) { try { console.error(`[versus] rival ghosts: ${e && e.message ? e.message : String(e)}`); } catch (_) { console.error('[versus] rival ghosts: (unprintable error)'); } }
      this.ghostFailed = true;
    }
    this.ghostCopy = g ? g.mem : null;
    return display.presentToAnsi(g ? g.mem : this.mem, g ? 0 : addr, this.prevCells, this.style);
  }

  fits(b) { return this.termRows >= b.top + b.rows && this.termCols >= b.left + b.cols; }

  // Where this racer's best run stood at this point of the race, or null once that run was over.
  pbPos(now = performance.now()) {
    const pb = this.opts.pb, ms = now - this.startedAt;
    if (!pb || !pb.track.length || ms > pb.result.ms) return null;
    while (this.pbStep + 1 < pb.track.length && pb.track[this.pbStep + 1][1] <= ms) this.pbStep++;
    const [, at, depth, route, x, y] = pb.track[this.pbStep];
    return at <= ms ? { depth, route, x, y, pb: true } : null;
  }

  // Ghosts: a dim '@' for each rival (gray) and for this racer's own best run (magenta, under any rival) on
  // this racer's depth and deck, on map play only, and only on
  // a tile this racer has seen (FOV_KNOWN) whose cell still shows the bare tile, so a ghost never
  // reveals an unexplored tile or covers the player, a robot, an item, a cursor or an overlay.
  // Returns { mem } (a copy of the block with ghosts) or null when there is nothing to draw.
  ghostFrame(addr) {
    const d = this.ghostDefs;
    if (!d || !(this.opts.rivals || this.opts.pb) || this.peek('st_game_state') !== GAME.PLAY || this.peek('st_mode') !== d.MODE_MAP) return null;
    const depth = this.peek('st_depth'), route = this.peek('st_route');   // each deck (st_route) at a depth is its own floor
    const pb = this.pbPos();
    const ghosts = [...(this.opts.rivals ? this.opts.rivals() : []), ...(pb ? [pb] : [])].filter(r => r.depth === depth && r.route === route && r.x >= 0 && r.x < d.MAP_W && r.y >= 0 && r.y < d.MAP_H);
    if (!ghosts.length) return null;
    const mem = this.mem, b = display.readBlock(mem, addr);
    if (!this.fits(b)) return null;   // a smaller terminal clamps cells to its edge, where a ghost could cover the player
    const tbl = this.sym[depth >= d.BAND_SLAG_MIN ? 'ren_tbl_slag' : depth >= d.BAND_CONDUIT_MIN ? 'ren_tbl_conduit' : 'ren_tbl_intake'];
    let copy = null;
    for (const r of ghosts) {
      const row = d.VIEW_ROW + r.y, col = d.VIEW_COL + r.x;
      if (row >= b.rows || col >= b.cols) continue;
      const idx = (r.y << d.MAP_SHIFT) | r.x;
      const fov = mem[this.sym.st_fov + idx];
      if (!(fov & d.FOV_KNOWN)) continue;
      const at = 4 + row * b.cols + col;
      const cell = mem[(addr + at) & 0xFFFF];
      const bare = mem[(tbl + (fov << d.RK_SHIFT) + mem[this.sym.st_rmap + idx]) & 0xFFFF];
      if (cell !== bare) continue;
      if (!copy) {
        const n = 4 + b.rows * b.cols;
        if (!this.ghostBuf || this.ghostBuf.length !== n) this.ghostBuf = new Uint16Array(n);
        copy = this.ghostBuf;
        if (addr + n <= mem.length) copy.set(mem.subarray(addr, addr + n));
        else for (let i = 0; i < n; i++) copy[i] = mem[(addr + i) & 0xFFFF];
      }
      if (copy[at] === cell) copy[at] = (r.pb ? d.FG_MAGENTA : d.FG_GRAY) | 64 | (cell & 0xF000);   // on the tile's own background
    }
    return copy ? { mem: copy } : null;
  }

  // ---- run loop -------------------------------------------------------------
  resume() {
    if (this.stopped) return;
    this.running = true;
    setImmediate(() => this.runBatch());
  }

  runBatch() {
    if (this.stopped || !this.running) return;
    try {
      fastRun(this, BATCH);
    } catch (e) {
      this.finish('error', e && e.message ? e.message : String(e));
      return;
    }
    if (this.running && !this.stopped) setImmediate(() => this.runBatch());
  }

  stop() {
    this.stopped = true;
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  finish(reason, detail) {
    if (this.stopped) return;
    if (reason === 'halt') { if (this.log && !this.log.end) this.logEnd('halt'); } else this.crashed = true;
    if (this.draining) { this.stop(); return; }
    this.stop();
    this.opts.onExit(reason, detail);
  }

  // ---- traps: nothing may touch the server's own terminal or process ---------
  executeTRAP() {
    if (far.isInserted(this.trapvec)) { far.execInserted(this); return; }
    switch (this.trapvec) {
      case display.TRAP_PRESENT: {
        if (this.draining) return;
        this.lastBlockAddr = this.r[this.sr];
        const out = this.presentFrame(this.lastBlockAddr);
        if (out) this.opts.onOutput(out);
        this.translator.reset();
        if (this.opts.onPresent) this.opts.onPresent(this.lastBlockAddr);
        return;
      }
      case TRAP_HALT:
        this.finish('halt');
        return;
      default:
        return super.executeTRAP();
    }
  }

  executeSleep() {
    // Every frame sleeps, and the end screen runs right after the finishing frame,
    // so this sees a finish at the moment it happens (finish order is exact).
    if (this.endState === null) {
      const st = this.peek('st_game_state');
      if (st === GAME.DEAD || st === GAME.WON) this.markEnd();
      else if (st === GAME.PLAY) this.noteDepth();
    }
    this.logFrame();
    this.running = false;
    if (this.draining) { if (!this.log.end) this.logEnd('frame'); return; }
    if (this.replayKeys && this.frame >= this.opts.replay.frames) { this.replayDone = true; if (this.opts.onReplayEnd) this.opts.onReplayEnd(); return; }
    this.sleepMs = this.r[this.sr];
    this.wake();
  }

  // End of the sleep: the next frame starts. Sleeps end on multiples of their length on the clock every VM
  // shares, so all racers' frames run in one wake-up of the process instead of one each.
  wake() {
    if (!this.speed) return;          // paused: setSpeed wakes it
    const ms = this.sleepMs / this.speed, now = performance.now();
    // The next multiple, or the one after when it is under a tenth of a sleep away (a timer fired early).
    const wait = ms ? (Math.floor(now / ms + 0.1) + 1) * ms - now : 0;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.sleepMs = null;
      this.frame++;
      this.deliver();
      this.running = true;
      this.runBatch();
    }, Math.ceil(wait));
  }

  // Playback speed: 1, 2, 4..., 0 pauses at the next frame boundary.
  setSpeed(speed) {
    this.speed = speed;
    if (this.sleepMs == null || this.stopped) return;   // mid-frame: the next sleep uses it
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.wake();
  }

  // Floor splits: the race time at which each new (shallower) depth was reached.
  noteDepth(now = performance.now()) {
    const d = this.peek('st_depth');
    if (d === this.lastDepth) return;
    this.lastDepth = d;
    if (!this.splits.length || d < this.splits[this.splits.length - 1].depth) this.splits.push({ depth: d, ms: Math.round(now - this.startedAt) });
  }
  markEnd() {
    const now = performance.now();   // the Surface split and the finish share one reading
    if (this.peek('st_game_state') === GAME.WON) this.noteDepth(now);   // the Surface (depth 0) is the last split
    const s = this.stats();
    this.endState = s.state;
    this.endAt = now;
    this.endStats = { depth: s.depth, best: s.best, core: s.core, kills: s.kills, turns: s.turns };
    this.endChronicle = this.chronicle();
  }

  executeMillis() {
    // The first read seeds the RNG (main_start), so it is the match seed for every racer.
    if (!this.seedServed) { this.seedServed = true; this.r[this.dr] = this.opts.seed & 0xFFFF; return; }
    this.r[this.dr] = Date.now() % 1000;
  }
  executeClear() { if (!this.draining) this.repaint(); }
  executeResetCursor() { if (!this.draining) this.opts.onOutput('\x1b[H'); }
  executeToggleCursor() { if (!this.draining) this.opts.onOutput(this.r[this.dr] === 0 ? '\x1b[?25l' : '\x1b[?25h'); }
  executeSound() { /* no sound over SSH */ }
  executeBoop() { /* no sound over SSH */ }
  executeWho() { /* no name.nnn */ }
  executeLccPlusBreakpoint() { /* ignore bp */ }
  readCharFromStdin() { throw new Error('blocking input is not supported over SSH'); }
  readLineFromStdin() { throw new Error('blocking input is not supported over SSH'); }
  raiseRuntimeError(e) { throw (e instanceof Error ? e : new Error(String(e))); }
  handleRuntimeError(e) { this.finish('error', e && e.message ? e.message : String(e)); }
}

module.exports = { RaceGame, GAME, SCHEMES };
