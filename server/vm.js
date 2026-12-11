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

const BATCH = 20000;
const RECORD = 16;                    // PART_SIZE and ETYPE_SIZE words (games/scrap/src/defs.ap)
const P_NAME = 1, ET_NAME = 0;
const NUM_SLOTS = 8, SLOT_SIZE = 2;
const PART_COUNT = 26, ETYPE_COUNT = 11;
const GAME = { TITLE: 0, PLAY: 1, DEAD: 2, WON: 3 };

class RaceGame extends InterpreterPlus {
  // opts: { build, seed, race, startDepth (sprint: start shallower; 0/none: the game's own), colorMode, rows, cols, onOutput(str), onExit(reason, detail), onPresent(blockAddr),
  //         startedAt (the race's start on the performance.now() clock, shared by every racer; default: now),
  //         rivals() -> [{ depth, route, x, y }] (live rival positions, drawn as ghosts on this racer's screen) }
  constructor(opts) {
    super();
    this.opts = opts;
    this.sym = opts.build.symbols;
    this.colorMode = opts.colorMode || 'truecolor';
    this.termRows = opts.rows || 31;
    this.termCols = opts.cols || 100;
    this.translator = display.createAnsiTranslator(this.colorMode);
    this._write = m => this.opts.onOutput(this.translator.translate(String(m)));
    this.prevCells = new Map();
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
    this.ghostFailed = false;         // a ghost error is logged once per racer, not every frame
    const d = this.opts.build.defines;
    this.ghostDefs = d && ['VIEW_ROW', 'VIEW_COL', 'MAP_W', 'MAP_H', 'MAP_SHIFT', 'FOV_KNOWN', 'RK_SHIFT', 'MODE_MAP', 'BAND_SLAG_MIN', 'BAND_CONDUIT_MIN', 'FG_GRAY']
      .every(k => Number.isInteger(d[k])) && ['ren_tbl_slag', 'ren_tbl_conduit', 'ren_tbl_intake', 'st_fov', 'st_rmap', 'st_mode', 'st_px', 'st_py', 'st_route'].every(k => this.sym[k] != null) ? d : null;
  }

  start() {
    this.loadExecutableBuffer(Buffer.from(this.opts.build.bytes), 'p');
    this.spInitial = this.r[6];
    // Splits, the finish (endAt) and race times are all on the one monotonic performance.now() clock,
    // from the race's own start, so one racer's VM loading after another's never shifts its times.
    this.startedAt = this.opts.startedAt ?? performance.now();
    if (this.opts.race) this.poke('st_race', 1);
    if (this.opts.startDepth && this.sym.st_race_depth != null) this.poke('st_race_depth', this.opts.startDepth);   // sprint
    this.keyQueue.push(' ');          // skip the title screen: everyone starts together
    this.resume();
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
  str(addr, max = 40) {
    let s = '';
    for (let a = addr & 0xFFFF; s.length < max; a = (a + 1) & 0xFFFF) {
      const c = this.mem[a] & 0xFF;
      if (!c) break;
      s += c >= 32 && c < 127 ? String.fromCharCode(c) : '?';
    }
    return s;
  }
  partName(id) { return id >= 1 && id <= PART_COUNT ? this.str(this.mem[this.sym.prt_catalog + (id - 1) * RECORD + P_NAME]) : null; }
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
      cause: this.peek('st_game_state') === GAME.DEAD ? this.robotName(this.peek('st_death_cause')) : null,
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
  pushKeys(chunk) {
    for (const ch of chunk) this.keyQueue.push(ch === '\r' || ch === '\n' ? '\n' : ch);
    if (this.keyQueue.length > 64) this.keyQueue.splice(0, this.keyQueue.length - 64);
  }

  // Repaint everything (after a resize or when the server drew over the screen).
  repaint(rows, cols) {
    if (rows) this.termRows = rows;
    if (cols) this.termCols = cols;
    this.prevCells.clear();
    let out = display.fillCanvasAnsi(this.termRows, this.termCols, this.colorMode);
    if (this.lastBlockAddr != null) {
      // Between frames the game may be mid-update (even mid-climb, with the old floor's st_fov), so
      // ghosts are never composed here: the last presented frame with ghosts is reused as it was.
      try { out += this.ghostCopy && this.fits(display.readBlock(this.ghostCopy, 0)) ? display.presentToAnsi(this.ghostCopy, 0, this.prevCells, { colorMode: this.colorMode })
        : display.presentToAnsi(this.mem, this.lastBlockAddr, this.prevCells, { colorMode: this.colorMode }); } catch (_) { /* mid-update */ }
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
    return display.presentToAnsi(g ? g.mem : this.mem, g ? 0 : addr, this.prevCells, { colorMode: this.colorMode });
  }

  fits(b) { return this.termRows >= b.top + b.rows && this.termCols >= b.left + b.cols; }

  // Live rival ghosts: a dim '@' for each rival on this racer's depth and deck, on map play only, and only on
  // a tile this racer has seen (FOV_KNOWN) whose cell still shows the bare tile, so a ghost never
  // reveals an unexplored tile or covers the player, a robot, an item, a cursor or an overlay.
  // Returns { mem } (a copy of the block with ghosts) or null when there is nothing to draw.
  ghostFrame(addr) {
    const d = this.ghostDefs;
    if (!d || !this.opts.rivals || this.peek('st_game_state') !== GAME.PLAY || this.peek('st_mode') !== d.MODE_MAP) return null;
    const depth = this.peek('st_depth'), route = this.peek('st_route');   // each deck (st_route) at a depth is its own floor
    const rivals = this.opts.rivals().filter(r => r.depth === depth && r.route === route && r.x >= 0 && r.x < d.MAP_W && r.y >= 0 && r.y < d.MAP_H);
    if (!rivals.length) return null;
    const mem = this.mem, b = display.readBlock(mem, addr);
    if (!this.fits(b)) return null;   // a smaller terminal clamps cells to its edge, where a ghost could cover the player
    const tbl = this.sym[depth >= d.BAND_SLAG_MIN ? 'ren_tbl_slag' : depth >= d.BAND_CONDUIT_MIN ? 'ren_tbl_conduit' : 'ren_tbl_intake'];
    let copy = null;
    for (const r of rivals) {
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
      copy[at] = d.FG_GRAY | 64 | (cell & 0xF000);   // dim gray '@' on the tile's own background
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
    this.stop();
    this.opts.onExit(reason, detail);
  }

  // ---- traps: nothing may touch the server's own terminal or process ---------
  executeTRAP() {
    switch (this.trapvec) {
      case far.TRAP_FARCALL: case far.TRAP_FARJUMP: far.execFarTrap(this); return;
      case display.TRAP_PRESENT:
        this.lastBlockAddr = this.r[this.sr];
        this.opts.onOutput(this.presentFrame(this.lastBlockAddr));
        this.translator.reset();
        if (this.opts.onPresent) this.opts.onPresent(this.lastBlockAddr);
        return;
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
    this.running = false;
    this.timer = setTimeout(() => { this.timer = null; this.resume(); }, this.r[this.sr]);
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
  executeClear() { this.repaint(); }
  executeResetCursor() { this.opts.onOutput('\x1b[H'); }
  executeToggleCursor() { this.opts.onOutput(this.r[this.dr] === 0 ? '\x1b[?25l' : '\x1b[?25h'); }
  executeSound() { /* no sound over SSH */ }
  executeBoop() { /* no sound over SSH */ }
  executeWho() { /* no name.nnn */ }
  executeLccPlusBreakpoint() { /* ignore bp */ }
  readCharFromStdin() { throw new Error('blocking input is not supported over SSH'); }
  readLineFromStdin() { throw new Error('blocking input is not supported over SSH'); }
  raiseRuntimeError(e) { throw (e instanceof Error ? e : new Error(String(e))); }
  handleRuntimeError(e) { this.finish('error', e && e.message ? e.message : String(e)); }
}

module.exports = { RaceGame, GAME };
