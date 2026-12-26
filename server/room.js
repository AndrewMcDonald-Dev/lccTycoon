'use strict';
// The versus room: one lobby, one race at a time, any number of racers.
// A "conn" is anything with { name, rows, cols, colorMode, write(str), close() };
// server.js adapts SSH channels to it, web.js browsers, and tests use plain objects. A conn with
// sprites(msg) also gets the map as tiles while its spritesOn is true: { b: depth band, d: layerDiff() }, or
// null when the screen shows no map (see layer.js).

const crypto = require('crypto');
const path = require('path');
const display = require(path.join(__dirname, '..', 'tools/lib/display'));
const { RaceGame, GAME, SCHEMES } = require('./vm');
const { utcDate, dailySeed, buildId } = require('./store');
const { Replays } = require('./replays');
const { tileLayer, layerDiff, usable } = require('./layer');
const T = require('./text');

const NEED_ROWS = 31;
const NEED_COLS = 100;
const HUD_ROW = 31;                   // 1-based terminal row under the 30-row game
const MAX_ROWS = 200;                 // guests pick their terminal size; bound what we draw
const MAX_COLS = 500;
const GLYPHS = Object.keys(display.GLYPH_PACKS), PALETTES = Object.keys(display.PALETTES);
const next = (list, v) => list[(list.indexOf(v) + 1) % list.length];
// How a member's terminal is drawn (display.js style): its color mode plus the member's glyph pack and palette.
const styleOf = m => ({ colorMode: m.conn.colorMode, glyphs: m.glyphs, palette: m.palette });
const clamp = (v, lo, hi, dflt) => (Number.isInteger(v) && v >= lo ? Math.min(v, hi) : dflt);
const bigEnough = c => c.rows >= NEED_ROWS && c.cols >= NEED_COLS;
// Shortened names keep their last character so robot, robot2, robot3 stay apart.
const shorten = (name, n) => (name.length <= n ? name : name.slice(0, n - 1) + name.slice(-1));
const VIEWS = ['lobby', 'board', 'chronicle', 'replays'];
const REPLAY_ROWS = 9;                 // replays per page: keys 1-9 play one
const SPEEDS = [1, 2, 4];              // playback speeds, picked with the same digits
const BOARD_ROWS = 10;
const TICKER_MS = 4000;               // a rival's climb or finish stays on the rival line this long
const TICKER_KEEP = 8;                // recent events kept, so each racer still has one about a rival
const CHAT_MAX = 60;                  // chars in one chat line
const CHAT_KEEP = 5;                  // recent chat lines the lobby shows
const CHAT_BURST = 3;                 // lines one member may send per CHAT_WINDOW_MS; more are dropped
const CHAT_WINDOW_MS = 5000;
const BEL = '\x07';
const SPRINT_DEPTH = 5;                // sprint races start here instead of the game's own Depth 10
const CHASSIS = T.chassis.length;       // chassis votes: ballot keys 1-4 (st_chassis 0-3)
const RULES = T.rules.length;           // rule votes: ballot keys 5-9 (st_mods bits 0-4)
const FULL_DEPTH = 10;                 // the game's START_DEPTH (games/scrap/src/defs.ap)

// Two snapshots (framePresented) that look the same, tiles included.
const sameWords = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const sameFrame = (f, snap, layer) => sameWords(f.snap, snap) && (f.layer && layer ? f.layer.band === layer.band && sameWords(f.layer.cells, layer.cells) : !f.layer && !layer);

class Room {
  // opts: { build, countdownMs = 3000, autoStartMs = 30000 (0: off), endScreenMs = 20000, pollMs = 250, maxPlayers = 8, seed(),
  //         spectateDelayMs = 0 (spectators see each racer's screen this long after the racer does),
  //         store (a Store, or none: nothing is saved), replays (a Replays; default: in memory only), now() = Date.now (picks the UTC day) }
  constructor(opts) {
    this.build = opts.build;
    this.buildId = buildId(opts.build);
    this.canSprite = usable(opts.build);
    this.web = false;               // browsers can join (web.js)
    this.store = opts.store || null;
    this.replays = opts.replays || new Replays(null);
    this.ids = 0;
    this.now = opts.now || Date.now;
    this.daily = false;               // next race runs on the daily seed (lobby 'd' toggles)
    this.rematch = false;             // next race reuses the last race's seed, off the daily board (lobby 'r' toggles)
    this.custom = null;               // next race runs on this typed seed 0..0xFFFF, off the daily board (lobby 'c' sets)
    this.sprint = false;              // next race starts at SPRINT_DEPTH, off the daily board (lobby 'p' toggles)
    this.shownDay = utcDate(this.now());   // UTC day the lobbies last showed
    this.countdownMs = opts.countdownMs === undefined ? 3000 : opts.countdownMs;
    this.autoStartMs = opts.autoStartMs === undefined ? 30000 : opts.autoStartMs;
    this.pollMs = opts.pollMs || 250;
    this.endScreenMs = opts.endScreenMs === undefined ? 20000 : opts.endScreenMs;
    this.maxPlayers = opts.maxPlayers || 8;
    this.spectateDelayMs = opts.spectateDelayMs || 0;
    this.nextSeed = opts.seed || (() => crypto.randomInt(0, 0x10000));
    this.members = [];                // { conn, name, ready, game, result }
    this.chat = [];                   // recent lobby chat: { name, text }, oldest first
    this.phase = 'lobby';             // lobby | countdown | race
    this.race = null;                 // { seed, racers: [member], startedAt (performance.now() clock) }
    this.lastResults = null;
    this.lastRace = null;             // { seed, daily, custom, sprint, chassis, mods } of the race in lastResults
    this.countdownTimer = null;
    this.countdownEnds = 0;
    this.autoStartAt = 0;             // with 2+ ready but not everyone: when the ready players start without the rest
    this.redrawTimer = null;
    this.poller = setInterval(() => this.tick(), this.pollMs);
    this.poller.unref();
  }

  close() {
    clearInterval(this.poller);
    if (this.redrawTimer) clearTimeout(this.redrawTimer);
    this.cancelCountdown();
    for (const m of [...this.members]) this.leave(m);
  }

  isFull() { return this.members.length >= this.maxPlayers; }

  uniqueName(raw) {
    let base = String(raw || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 12) || 'robot';
    let name = base;
    for (let i = 2; this.members.some(m => m.name.toLowerCase() === name.toLowerCase()); i++) name = `${base.slice(0, 10)}${i}`;
    return name;
  }

  join(conn) {
    conn.rows = clamp(conn.rows, 1, MAX_ROWS, 24);
    conn.cols = clamp(conn.cols, 1, MAX_COLS, 80);
    const m = { conn, id: ++this.ids, name: this.uniqueName(conn.name), fp: conn.fp || null, ready: false, game: null, result: null, lobbyText: null, view: 'lobby',
      watch: null, specPrev: new display.DrawnCells(), frames: [], shown: null,   // watch: the racer this member spectates; frames/shown: this racer's delayed screens
      typing: null, sent: [], seedBuf: null,   // typing: chat line being typed (null: not typing); sent: when this member's recent lines went out; seedBuf: custom seed being typed (null: not typing)
      ballot: false, vote: { chassis: null, mods: 0 },   // ballot: the vote page is open; vote: this member's picks (kept between races)
      keys: SCHEMES[0],           // movement key scheme (lobby 'm' cycles; this session only)
      layer: null, tiles: [],     // layer: the map tiles this member's browser shows (layer.js), or null; tiles: two buffers for its own game's
      bar: null,                  // what row 31 shows during a game, a replay or spectating (see drawBar)
      show: null, page: 0,        // show: the replay being watched ({ game, entry, speed, paused }); page of the replay list
      glyphs: GLYPHS[0], palette: PALETTES[0] };   // lobby 'g' and 'o' cycle them; this session only
    this.members.push(m);
    conn.write('\x1b[?1049h\x1b[?25l');
    if (this.phase === 'countdown') { this.cancelCountdown(); this.syncAutoStart(); }
    this.requestLobbies();
    return m;
  }

  leave(m) {
    if (!this.members.includes(m)) return;
    console.log(`[versus] ${m.name} left (${this.members.length - 1} online)`);
    this.stopGame(m, 'left');
    if (m.show) m.show.game.stop();
    m.show = null;
    m.watch = null;
    m.specPrev.clear();
    const before = this.outcome();
    this.members = this.members.filter(x => x !== m);
    if (this.outcome() !== before) this.cancelCountdown();   // their votes decided the setup: maybeCountdown starts over
    try { m.conn.write('\x1b[0m\x1b[?25h\x1b[?1049l'); m.conn.close(); } catch (_) { /* gone */ }
    this.maybeEndRace();
    this.maybeCountdown();
    this.syncAutoStart();
    this.requestLobbies();
  }

  resize(m, rows, cols) {
    rows = clamp(rows, 1, MAX_ROWS, m.conn.rows);
    cols = clamp(cols, 1, MAX_COLS, m.conn.cols);
    if (rows === m.conn.rows && cols === m.conn.cols) return;
    m.conn.rows = rows;
    m.conn.cols = cols;
    if (m.game) { m.game.repaint(rows, cols); this.drawHud(m); return; }
    if (m.show && bigEnough(m.conn)) { m.show.game.repaint(rows, cols); this.drawReplayHud(m); return; }
    if (m.watch && bigEnough(m.conn)) { this.paintSpectator(m); return; }
    if (m.show) this.closeReplay(m);
    if (m.watch) this.unwatch(m);
    if (m.ready && !bigEnough(m.conn)) { m.ready = false; this.cancelCountdown(); this.syncAutoStart(); }
    this.requestLobbies();          // lobbyText includes the size, so this member redraws
  }

  input(m, data) {
    if (!this.members.includes(m)) return;
    let s = data.toString('utf8');
    if (m.game) {
      m.esc = 0;
      if (s.includes('\x03')) { this.forfeit(m); return; }   // Ctrl-C: give up, back to the lobby
      m.game.pushKeys(s);
      return;
    }
    if (/[\x03\x04]/.test(s)) { this.leave(m); return; }
    s = this.stripEscapes(m, s);
    if (m.typing !== null) { this.chatInput(m, s); return; }   // q, d, r, digits... are letters of the line
    if (m.seedBuf !== null) { this.seedInput(m, s); return; }
    if (/[qQ]/.test(s)) { this.leave(m); return; }
    if (m.ballot) { this.ballotInput(m, s); return; }
    if (m.show) { this.replayInput(m, s); return; }
    if (m.watch) {
      // An Esc that ends a chunk is taken as the Esc key. The parser keeps its state, so the
      // rest of a sequence split across packets (F2 = ESC O Q) is still dropped, not read as keys.
      if (m.esc === 1 || /[bB]/.test(s)) this.unwatch(m);
      else if (/[\t\]]/.test(s)) this.watchNext(m, 1);
      else if (s.includes('[')) this.watchNext(m, -1);
      return;
    }
    if (s.includes('\t')) { m.view = VIEWS[(VIEWS.indexOf(m.view) + 1) % VIEWS.length]; this.requestLobbies(); return; }
    if (m.view === 'replays') { this.replayListInput(m, s); return; }
    if (m.view !== 'lobby') return;             // board / chronicle: only Tab and q do anything
    if (/[sS]/.test(s) && this.phase === 'race' && bigEnough(m.conn)) { this.watchNext(m, 1); return; }
    if (/[tT]/.test(s)) { m.typing = ''; this.requestLobbies(); return; }
    if (/[mM]/.test(s)) { m.keys = next(SCHEMES, m.keys); this.requestLobbies(); return; }
    if (/[gG]/.test(s)) { m.glyphs = next(GLYPHS, m.glyphs); this.requestLobbies(); return; }
    if (/[oO]/.test(s)) { m.palette = next(PALETTES, m.palette); this.requestLobbies(); return; }
    if (/[vV]/.test(s) && this.phase !== 'race') { m.ballot = true; this.requestLobbies(); return; }
    const taunt = s.match(/[1-9]/);
    if (taunt && T.taunts[taunt[0] - 1]) { this.say(m, T.taunts[taunt[0] - 1]); return; }
    if (/[cC]/.test(s) && this.phase !== 'race') { m.seedBuf = ''; this.requestLobbies(); return; }
    const seedKey = this.phase === 'race' ? null : /[dD]/.test(s) ? 'd' : /[rR]/.test(s) && this.lastRace ? 'r' : /[pP]/.test(s) ? 'p' : null;
    if (seedKey) {
      // Daily excludes every other mode (only plain full races rank); rematch and a typed seed exclude each other.
      if (seedKey === 'd') { this.daily = !this.daily; this.rematch = false; this.custom = null; this.sprint = false; }
      else if (seedKey === 'r') { this.rematch = !this.rematch; this.daily = false; this.custom = null; }
      else { this.sprint = !this.sprint; this.daily = false; }
      this.modeChanged();
      return;
    }
    // One toggle per chunk: Enter may arrive as \r\n, and a pasted burst is one press.
    if (/[\r\n ]/.test(s) && this.phase !== 'race' && (m.ready || bigEnough(m.conn))) {
      m.ready = !m.ready;
      if (!m.ready) this.cancelCountdown();
      this.maybeCountdown();
      this.syncAutoStart();
      this.requestLobbies();
    }
  }

  // ---- map tiles for browsers ------------------------------------------------------
  wantsSprites(m) { return this.canSprite && !!m.conn.sprites && m.conn.spritesOn; }

  // Bring m's browser from the tiles it shows to `layer` (null: none).
  sendLayer(m, layer) {
    if (!m.conn.sprites) return;
    if (!layer || !this.wantsSprites(m)) { if (m.layer) { m.layer = null; m.conn.sprites(null); } return; }
    const d = layerDiff(m.layer && m.layer.band === layer.band ? m.layer.cells : null, layer.cells);
    if (d.length) m.conn.sprites({ b: layer.band, d });
    m.layer = layer;
  }

  // The tiles of the frame `game` just sent to m. An error only costs the tiles.
  gameLayer(m, game, addr) {
    if (!this.wantsSprites(m)) { this.sendLayer(m, null); return; }
    try {
      const g = game.ghostCopy, spare = m.layer && m.layer.cells === m.tiles[0] ? 1 : 0;
      const layer = tileLayer(game, g || game.mem, g ? 0 : addr, m.tiles[spare]);
      if (layer) m.tiles[spare] = layer.cells;
      this.sendLayer(m, layer);
    }
    catch (e) { console.error(`[versus] map tiles for ${m.name}: ${e.message}`); this.sendLayer(m, null); }
  }

  // The browser switched between tiles and text: a paused replay sends no frame of its own.
  spritesChanged(m) {
    if (m.show && m.show.game.lastBlockAddr != null && (m.show.paused || m.show.done)) this.gameLayer(m, m.show.game, m.show.game.lastBlockAddr);
    else if (m.watch) this.drawSpectatorFrame(m);
  }

  // ---- replays --------------------------------------------------------------------
  // Runs saved on this build, newest first (another build would play out differently).
  playable() { return this.replays.list.filter(e => e.build === this.buildId); }

  replayListInput(m, s) {
    const all = this.playable(), pages = Math.max(1, Math.ceil(all.length / REPLAY_ROWS));
    m.page = Math.min(m.page, pages - 1);
    const pick = s.match(/[1-9]/);
    if (pick) { const e = all[m.page * REPLAY_ROWS + Number(pick[0]) - 1]; if (e) this.openReplay(m, e); return; }
    if (/[nN]/.test(s)) m.page = (m.page + 1) % pages;
    else if (/[pP]/.test(s)) m.page = (m.page + pages - 1) % pages;
    this.requestLobbies();
  }

  // Not while a race on the same seed is running: it would show that race's floors to whoever tells the racers.
  locked(e) { return this.phase === 'race' && this.race.seed === e.seed; }

  openReplay(m, entry) {
    if (!bigEnough(m.conn) || this.locked(entry)) return;
    const replay = this.replays.load(entry);
    if (!replay || replay.build !== this.buildId) { this.requestLobbies(); return; }
    const game = new RaceGame({
      build: this.build, seed: replay.seed, replay, ...styleOf(m), rows: m.conn.rows, cols: m.conn.cols,
      onOutput: out => m.conn.write(out),
      onExit: (reason, detail) => {
        if (reason === 'error') { console.error(`[versus] replay ${entry.file}: ${detail}`); this.closeReplay(m); return; }
        if (m.show) { m.show.done = true; this.drawReplayHud(m); }   // the run ended by quitting
      },
      onPresent: addr => this.gameLayer(m, game, addr),
      onReplayEnd: () => { if (m.show) { m.show.done = true; this.drawReplayHud(m); } },
    });
    m.show = { game, entry, speed: 1, paused: false, done: false };
    game.start();
    this.drawReplayHud(m);
    this.requestLobbies();
  }

  closeReplay(m) {
    if (!m.show) return;
    m.show.game.stop();
    m.show = null;
    m.lobbyText = null;
    this.requestLobbies();
  }

  // Space pauses, 1 / 2 / 4 set the speed, b or Esc goes back to the list.
  replayInput(m, s) {
    if (m.esc === 1 || /[bB]/.test(s)) { this.closeReplay(m); return; }
    const v = m.show, pick = SPEEDS.find(n => s.includes(String(n)));
    if (pick) { v.speed = pick; v.paused = false; } else if (s.includes(' ')) v.paused = !v.paused; else return;
    v.game.setSpeed(v.paused ? 0 : v.speed);
    this.drawReplayHud(m);
  }

  drawReplayHud(m) {
    const { rows, cols } = m.conn, style = styleOf(m), width = Math.min(cols, NEED_COLS), v = m.show;
    if (rows < HUD_ROW) return;
    const left = this.phase === 'countdown' && m.ready ? Math.max(1, Math.ceil((this.countdownEnds - Date.now()) / 1000)) : 0;
    const text = T.replayHud(v.entry, { depth: v.game.peek('st_depth'), state: v.game.peek('st_game_state'), speed: v.speed, paused: v.paused, done: v.done, ms: v.game.frame * 50 }, left);
    this.drawBar(m, v.game, text, width, style);
  }

  replayLines(m) {
    const all = this.playable(), pages = Math.max(1, Math.ceil(all.length / REPLAY_ROWS));
    const page = Math.min(m.page, pages - 1), others = this.replays.list.length - all.length;
    const lines = [T.replaysTitle(all.length, page + 1, pages), ''];
    if (!bigEnough(m.conn)) lines.push(T.tooSmall(m.conn.cols, m.conn.rows), '');
    if (!all.length) lines.push(T.replaysEmpty);
    else lines.push(T.replaysHead);
    all.slice(page * REPLAY_ROWS, (page + 1) * REPLAY_ROWS).forEach((e, i) => lines.push(T.replayRow(i + 1, e, this.locked(e))));
    if (others) lines.push('', T.replaysOther(others));
    lines.push('', T.replayListKeys(pages > 1));
    return lines;
  }

  // ---- race setup ballot ----------------------------------------------------------
  // 1-4 vote for a chassis, 5-9 for a rule (the same key again takes the vote back);
  // v, Enter or Esc goes back to the lobby.
  ballotInput(m, s) {
    const before = this.outcome();
    for (const ch of s) {
      const n = ch >= '1' && ch <= '9' ? ch - 1 : -1;
      if (n >= 0 && n < CHASSIS) m.vote.chassis = m.vote.chassis === n ? null : n;
      else if (n >= CHASSIS && n < CHASSIS + RULES) m.vote.mods ^= 1 << (n - CHASSIS);
      else if (/[vV\r\n]/.test(ch)) { m.ballot = false; break; }
    }
    if (m.esc === 1) m.ballot = false;
    if (this.outcome() !== before) this.modeChanged();   // a new outcome restarts a running countdown
    else this.requestLobbies();
  }

  // The votes of the players who would race now (the ready ones; everyone while nobody is ready)
  // and what they add up to. Chassis: most votes, a tie or no vote is the Standard Frame. Rules:
  // on with more than half of the voters. The daily race is always the standard one.
  setup() {
    const ready = this.members.filter(m => m.ready);
    const voters = ready.length ? ready : this.members;
    const chassisVotes = T.chassis.map((_, i) => voters.filter(m => m.vote.chassis === i).length);
    const ruleVotes = T.rules.map((_, i) => voters.filter(m => m.vote.mods >> i & 1).length);
    const top = Math.max(...chassisVotes);
    const chassis = this.daily || !top || chassisVotes.filter(n => n === top).length > 1 ? 0 : chassisVotes.indexOf(top);
    const mods = this.daily ? 0 : ruleVotes.reduce((bits, n, i) => (n * 2 > voters.length ? bits | 1 << i : bits), 0);
    return { chassis, mods, chassisVotes, ruleVotes, voters: voters.length };
  }

  // The voted setup as one number, to see whether it changed.
  outcome() { const { chassis, mods } = this.setup(); return chassis << RULES | mods; }

  // ---- lobby chat ---------------------------------------------------------------
  // Typing a line: printable ASCII is kept (control bytes and anything else are dropped),
  // Backspace deletes, Enter sends, an Esc that ends a chunk cancels.
  chatInput(m, s) {
    if (m.esc === 1) { m.typing = null; this.requestLobbies(); return; }
    for (const ch of s) {
      if (ch === '\r' || ch === '\n') { const line = m.typing; m.typing = null; this.say(m, line); this.requestLobbies(); return; }
      if (ch === '\x7f' || ch === '\b') m.typing = m.typing.slice(0, -1);
      else if (ch >= ' ' && ch <= '~' && m.typing.length < CHAT_MAX) m.typing += ch;
    }
    this.requestLobbies();
  }

  // Post a line to every lobby; at most CHAT_BURST lines per member per CHAT_WINDOW_MS.
  say(m, text) {
    text = String(text).replace(/[^ -~]/g, '').trim().slice(0, CHAT_MAX);
    if (!text) return;
    const now = Date.now();
    m.sent = m.sent.filter(t => now - t < CHAT_WINDOW_MS);
    if (m.sent.length >= CHAT_BURST) return;
    m.sent.push(now);
    this.chat.push({ name: m.name, text });
    if (this.chat.length > CHAT_KEEP) this.chat.splice(0, this.chat.length - CHAT_KEEP);
    this.requestLobbies();
  }

  // Everyone sees which seed and start the race will use before it starts.
  modeChanged() {
    const restart = this.phase === 'countdown';
    this.cancelCountdown();
    if (restart) this.maybeCountdown();
    this.requestLobbies();
  }

  // Typing a custom seed: 1-4 hex digits, Backspace deletes, Enter sets it for the room
  // (empty: back to a random seed), an Esc that ends a chunk cancels.
  seedInput(m, s) {
    if (m.esc === 1) { m.seedBuf = null; this.requestLobbies(); return; }
    for (const ch of s) {
      if (ch === '\r' || ch === '\n') {
        const buf = m.seedBuf;
        m.seedBuf = null;
        if (this.phase === 'race') { this.requestLobbies(); return; }   // a race started while typing
        this.custom = buf ? parseInt(buf, 16) : null;
        if (this.custom !== null) { this.daily = false; this.rematch = false; }
        this.modeChanged();
        return;
      }
      if (ch === '\x7f' || ch === '\b') m.seedBuf = m.seedBuf.slice(0, -1);
      else if (/[0-9a-fA-F]/.test(ch) && m.seedBuf.length < 4) m.seedBuf += ch.toUpperCase();
    }
    this.requestLobbies();
  }

  // Drop terminal escape sequences (arrow / function keys: ESC [ ... final, ESC O x,
  // and the Linux console's F1-F5, ESC [ [ x),
  // even when they arrive split across packets; a lone Esc is just dropped.
  stripEscapes(m, s) {
    let out = '';
    for (const ch of s) {
      if (m.esc === 1) {                         // after ESC
        if (ch === '[' || ch === 'O') { m.esc = ch === '[' ? 4 : 3; continue; }
        m.esc = 0;                               // lone Esc: this byte is an ordinary key
      } else if (m.esc === 4 && ch === '[') {    // ESC [ [: Linux console F1-F5, one more byte
        m.esc = 3;
        continue;
      } else if (m.esc === 2 || m.esc === 4) {   // CSI: parameters until a final byte @..~
        m.esc = 2;
        if (ch >= '@' && ch <= '~') m.esc = 0;
        continue;
      } else if (m.esc === 3) { m.esc = 0; continue; }   // SS3: one final byte
      if (ch === '\x1b') { m.esc = 1; continue; }
      out += ch;
    }
    return out;
  }

  // ---- countdown / race -----------------------------------------------------
  maybeCountdown() {
    if (this.phase !== 'lobby' || !this.members.length || !this.members.every(m => m.ready)) return;
    this.phase = 'countdown';
    this.countdownEnds = Date.now() + this.countdownMs;
    let rung = 0;                     // the count last rung (a timer that fires a little early repeats a count)
    const step = () => {
      if (this.phase !== 'countdown') return;
      if (Date.now() >= this.countdownEnds) { this.startRace(); return; }
      const count = Math.ceil((this.countdownEnds - Date.now()) / 1000);
      if (count !== rung) { rung = count; for (const m of this.members) if (!m.game && !m.watch) m.conn.write(BEL); }   // one ring per count
      this.requestLobbies();
      // Wake at the next whole second left (a timer that fires a little early would otherwise sleep past the last count).
      this.countdownTimer = setTimeout(step, (Math.max(1, this.countdownEnds - Date.now()) - 1) % 1000 + 1);
    };
    step();
  }

  // Two or more players ready for autoStartMs start without the ones who are not,
  // so one idle player cannot hold up the room. The wait starts when a second player
  // readies in the lobby and is dropped as soon as fewer than two are ready; a countdown that is
  // cancelled leaves it running (toggling ready cannot hold the room forever).
  syncAutoStart() {
    const ready = this.phase !== 'race' && this.autoStartMs ? this.members.filter(m => m.ready).length : 0;
    if (ready < 2) { if (this.autoStartAt) { this.autoStartAt = 0; this.requestLobbies(); } return false; }
    if (!this.autoStartAt && this.phase === 'lobby') { this.autoStartAt = Date.now() + this.autoStartMs; this.requestLobbies(); }
    return true;
  }

  // Poll: start the race once the wait runs out.
  autoStart() {
    if (!this.syncAutoStart() || this.phase !== 'lobby') return;
    if (Date.now() >= this.autoStartAt) { this.startRace(); return; }
    this.requestLobbies();          // the seconds left change; unchanged lobby text is not redrawn
  }

  cancelCountdown() {
    if (this.countdownTimer) clearTimeout(this.countdownTimer);
    this.countdownTimer = null;
    if (this.phase === 'countdown') this.phase = 'lobby';
  }

  startRace() {
    this.cancelCountdown();
    const racers = this.members.filter(m => m.ready);
    if (!racers.length) return;
    this.phase = 'race';
    this.autoStartAt = 0;
    const date = utcDate(this.now());
    const daily = this.daily ? { date, build: this.buildId, seed: dailySeed(date) } : null;
    const custom = !daily && this.custom !== null;
    const rematch = !daily && !custom && this.rematch && !!this.lastRace;
    const seed = daily ? daily.seed : custom ? this.custom : rematch ? this.lastRace.seed : this.nextSeed();
    const sprint = !daily && this.sprint ? SPRINT_DEPTH : 0;
    const { chassis, mods } = this.setup();
    // One start on the monotonic clock for every racer: finish times (result.at, VM splits) are on it too.
    this.race = { seed, daily, rematch, custom, sprint, chassis, mods, racers, startedAt: performance.now(), runs: new Map() };
    for (const m of this.members) {
      m.ballot = false;
      if (m.show && (racers.includes(m) || this.locked(m.show.entry))) this.closeReplay(m);
    }
    for (const m of racers) {
      m.conn.write(BEL);            // go
      m.typing = null;
      m.seedBuf = null;
      m.ready = false;
      m.result = null;
      m.frames = [];
      m.shown = null;
      m.game = new RaceGame({
        build: this.build, seed: this.race.seed, race: true, startDepth: sprint, chassis, mods, keys: m.keys,
        ...styleOf(m), rows: m.conn.rows, cols: m.conn.cols, startedAt: this.race.startedAt,
        onOutput: s => m.conn.write(s),
        onExit: (reason, detail) => this.gameExited(m, reason, detail),
        onPresent: addr => this.framePresented(m, addr),
        rivals: () => this.rivalPositions(m), pb: this.bestRun(m),
      });
      m.game.start();
    }
    this.noteEvents();              // everyone's start, so a finish before the first poll is still news
    this.requestLobbies();
  }

  // Record the racer's result (if not yet) and stop their game. A finish the VM
  // saw (destroyed / surfaced) wins over `fallback`, whatever happened after it.
  stopGame(m, fallback) {
    this.recordResult(m, fallback);
    if (!m.game) return;
    m.game.stop();
    if (this.race && m.result && !this.race.runs.has(m)) this.keepRun(m);
    m.game = null;
    m.frames = [];
    m.shown = null;
    this.syncSpectators();
  }

  // The racer's best earlier run on this race's seed, start and rules, for its ghost and split times.
  bestRun(m) {
    const { seed, sprint, chassis, mods } = this.race;
    try {
      const e = this.replays.best({ build: this.buildId, seed, race: { startDepth: sprint, chassis, mods } }, m);
      return e && this.replays.load(e);
    } catch (e) { console.error(`[versus] no best run for ${m.name}: ${e.message}`); return null; }
  }

  // How far m is behind (+) or ahead (-) of its best run, in ms: the difference at the last floor both
  // reached, growing once the best run's next floor time has passed; 'new' on a floor the best run never saw;
  // null without a best run.
  pbDelta(m, now = performance.now()) {
    const g = m.game, pb = g && g.opts && g.opts.pb;
    if (!pb || !g.splits.length) return null;
    const mine = g.splits[g.splits.length - 1], then = pb.splits.find(s => s.depth === mine.depth);
    if (!then) return 'new';
    const next = pb.splits.find(s => s.depth === mine.depth - 1), at = m.result ? m.result.ms : now - g.startedAt;
    return Math.max(mine.ms - then.ms, next && mine.depth > 0 ? at - next.ms : -Infinity);
  }

  // Take the racer's replay now; it is saved with the others when the race ends.
  keepRun(m) {
    try { this.race.runs.set(m, { run: m.game.takeReplay(), who: { handle: m.name, fp: m.fp, id: m.id }, result: m.result }); }
    catch (e) { console.error(`[versus] no replay of ${m.name}: ${e.message}`); }
  }

  saveReplays() {
    const { daily, rematch, custom, sprint, chassis, mods } = this.race, at = new Date(this.now()).toISOString();
    const race = { mode: daily ? 'daily' : custom ? 'custom' : rematch ? 'rematch' : 'random', startDepth: sprint, chassis, mods };
    const runs = [...this.race.runs.values()].map(r => ({ ...r, place: this.lastResults.find(x => x.name === r.who.handle).place }));
    for (const { run, who, result, place } of runs.sort((a, b) => b.place - a.place)) {   // the winner's last, so it lists first
      if (!run) continue;
      const { outcome, ms } = result, { best, turns, kills } = run.final;   // a run cut off in a frame plays that frame out
      try { this.replays.add(run, { at, build: this.buildId, race, who, result: { place, outcome, best, ms, turns, kills } }); }
      catch (e) { console.error(`[versus] could not save the replay of ${who.handle}: ${e.message}`); }
    }
  }

  recordResult(m, fallback) {
    if (m.result || !m.game) return;
    const g = m.game, s = g.stats();
    if (g.endState === null && (s.state === GAME.WON || s.state === GAME.DEAD)) g.markEnd();   // finished, not yet slept
    if (g.endState === GAME.WON || g.endState === GAME.DEAD) {
      m.result = { outcome: g.endState === GAME.WON ? 'won' : 'dead', ...g.endStats, at: g.endAt, chronicle: g.endChronicle };
    } else if (fallback) {
      m.result = { outcome: fallback, depth: s.depth, best: s.best, core: s.core, kills: s.kills, turns: s.turns, at: performance.now(), chronicle: g.chronicle() };
    }
    if (m.result) { m.result.ms = Math.max(0, Math.round(m.result.at - g.startedAt)); m.frames = []; m.shown = null; }
  }

  // Where every other racer still racing stood at its own last frame (their ghosts on m's screen).
  // A rival's VM can pause mid-turn (mid-climb: new depth, old x/y), so live memory is not read.
  rivalPositions(m) {
    const out = [];
    for (const r of this.race ? this.race.racers : []) {
      if (r !== m && r.game && !r.result && r.game.endState === null && r.game.livePos) out.push(r.game.livePos);
    }
    return out;
  }

  forfeit(m) {
    this.stopGame(m, 'quit');
    this.backToLobby(m);
  }

  gameExited(m, reason, detail) {
    if (!m.game) return;
    if (reason === 'error') console.error(`[versus] ${m.name}: game error: ${detail}`);
    this.stopGame(m, reason === 'error' ? 'crashed' : 'quit');
    this.backToLobby(m);
  }

  backToLobby(m) {
    m.lobbyText = null;
    this.maybeEndRace();
    this.requestLobbies();
  }

  // The race is over once every racer has a result. Finished racers see their
  // end screen until they press a key, or (once everyone has a result) until
  // endScreenMs after their own finish, so one idle player cannot hold up the next race.
  maybeEndRace() {
    if (this.phase !== 'race') return;
    if (this.race.racers.some(m => !m.result)) return;
    const now = performance.now();
    for (const m of this.race.racers) {
      if (m.game && now - m.result.at >= this.endScreenMs) { this.stopGame(m); m.lobbyText = null; }
    }
    if (this.race.racers.some(m => m.game)) return;
    this.lastResults = this.standings();
    this.lastRace = { seed: this.race.seed, daily: this.race.daily, custom: this.race.custom, sprint: this.race.sprint,
      chassis: this.race.chassis, mods: this.race.mods };
    this.save();
    this.saveReplays();
    this.race = null;
    this.phase = 'lobby';
    for (const m of this.members) m.result = null;
    this.syncSpectators();
    this.maybeCountdown();
    this.requestLobbies();
  }

  save() {
    if (!this.store) return;
    const runs = this.lastResults.map(r => ({ fp: r.fp, handle: r.name, place: r.place, outcome: r.outcome, best: r.best, ms: r.ms, turns: r.turns, kills: r.kills }));
    const special = !!(this.race.sprint || this.race.chassis || this.race.mods);   // not a standard full climb
    try { this.store.recordRace(runs.map(r => ({ ...r, special })), this.race.daily); } catch (e) { console.error(`[versus] could not save race results: ${e.message}`); }
    // History: every racer, guests too, by handle only (no fingerprints).
    const { seed, daily, rematch, custom, sprint, chassis, mods } = this.race;
    const entry = { at: new Date(this.now()).toISOString(), build: this.buildId, seed, mode: daily ? 'daily' : custom ? 'custom' : rematch ? 'rematch' : 'random',
      ...(sprint ? { sprint } : {}),   // start depth of a sprint race
      ...(chassis ? { chassis: T.chassis[chassis].name } : {}),
      ...(mods ? { rules: T.rules.filter((_, i) => mods >> i & 1).map(r => r.name) } : {}),
      racers: runs.map(({ fp, handle, place, ...r }) => ({ place, handle, ...r, ranked: !!fp })) };
    try { this.store.logRace(entry); } catch (e) { console.error(`[versus] could not log the race: ${e.message}`); }
  }

  // Poll: record finishes the VMs saw, and refresh rival lines and lobbies.
  tick() {
    const day = utcDate(this.now());
    if (day !== this.shownDay) { this.shownDay = day; this.requestLobbies(); }   // idle lobbies show the new day's seed and board
    this.autoStart();
    for (const m of this.members) if (m.show) this.drawReplayHud(m);
    if (this.phase !== 'race') return;
    for (const m of this.race.racers) this.recordResult(m);
    this.syncSpectators();          // a racer who just finished is no longer watched
    this.noteEvents();
    this.maybeEndRace();
    if (this.phase !== 'race') return;
    for (const m of this.race.racers) if (m.game) this.drawHud(m);
    for (const m of this.members) if (m.watch) this.drawSpectatorHud(m);
    this.drawLobbies();
  }

  // Standings: finished-on-the-surface first (earliest), then shallowest depth reached,
  // then still racing, then kills, then fewer turns.
  standings() {
    if (!this.race) return [];
    const rows = this.race.racers.map(m => {
      const s = m.result || (m.game ? m.game.stats() : { depth: 0, best: 0, core: 0, kills: 0, turns: 0 });
      return { name: m.name, fp: m.fp, outcome: m.result ? m.result.outcome : 'racing', depth: s.depth, best: s.best, core: s.core, kills: s.kills, turns: s.turns, at: m.result ? m.result.at : Infinity, ms: m.result ? m.result.ms : null, chronicle: m.result ? m.result.chronicle : null };
    });
    rows.sort((a, b) => {
      const aw = a.outcome === 'won', bw = b.outcome === 'won';
      if (aw !== bw) return aw ? -1 : 1;
      if (aw) return a.at - b.at;
      const ar = a.outcome === 'racing' ? 0 : 1, br = b.outcome === 'racing' ? 0 : 1;   // still racing beats out, at equal depth
      return a.best - b.best || ar - br || b.kills - a.kills || a.turns - b.turns;
    });
    rows.forEach((r, i) => { r.place = i + 1; });
    return rows;
  }

  // Rival ticker: compare each racer's standing with the last poll and keep its climbs
  // (racing at a shallower depth, not yet the Surface: a win is its own event) and finishes
  // (outcome changed) as events, newest last; events seen in one poll go in the order they
  // happened (a climb at the VM's floor split for that depth, a finish at its result time).
  noteEvents(now = performance.now()) {
    const race = this.race;
    race.seen = race.seen || new Map();
    race.events = race.events || [];
    const fresh = [];
    for (const r of this.standings()) {
      const was = race.seen.get(r.name);
      const kind = !was ? null : r.outcome !== was.outcome ? r.outcome : r.outcome === 'racing' && r.depth > 0 && r.depth < was.depth ? 'climb' : null;
      const g = kind === 'climb' && (race.racers.find(x => x.name === r.name) || {}).game;
      const split = g && g.splits ? g.splits.find(x => x.depth === r.depth) : null;
      if (g && g.splits && !split) continue;    // VM paused mid-climb: its split comes at the turn's end, take it next poll
      race.seen.set(r.name, { depth: r.depth, outcome: r.outcome });
      if (!kind) continue;
      const when = kind !== 'climb' ? r.at : split ? g.startedAt + split.ms : now;
      fresh.push({ ev: { name: r.name, kind, depth: r.depth, at: now }, when: Number.isFinite(when) ? when : now });
    }
    fresh.sort((a, b) => a.when - b.when);
    for (const f of fresh) race.events.push(f.ev);
    if (race.events.length > TICKER_KEEP) race.events.splice(0, race.events.length - TICKER_KEEP);
  }

  // ---- spectating ---------------------------------------------------------------
  // Members not in the race can watch a racer still racing (not one on its end screen).
  // Each spectator keeps its own redraw cache (specPrev) and color mode. Every racer frame
  // is snapshotted as presented (so a spectator never sees a half-drawn block); with
  // spectateDelayMs a frame is shown that much later. Racers present every FRAME_MS
  // (50 ms) while racing, so delivery rides on the racer's own presents.
  watchable() { return this.phase === 'race' ? this.race.racers.filter(r => r.game && !r.result && r.game.endState === null && this.members.includes(r)) : []; }

  // Watch the next (dir 1) or previous (-1) live racer after the current one.
  watchNext(m, dir) {
    const live = this.watchable();
    if (!live.length) { this.unwatch(m); return; }
    const order = this.race.racers;
    const from = m.watch ? order.indexOf(m.watch) : dir > 0 ? -1 : order.length;
    for (let i = 1; i <= order.length; i++) {
      const r = order[(from + dir * i + order.length * 2) % order.length];
      if (live.includes(r)) { this.watch(m, r); return; }
    }
  }

  watch(m, racer) {
    if (m.watch === racer) return;
    m.watch = racer;                // m.esc is kept: the rest of a split escape sequence is still dropped
    this.paintSpectator(m);
    this.requestLobbies();          // other lobbies list this member as watching
  }

  unwatch(m) {
    if (!m.watch) return;
    m.watch = null;
    m.specPrev.clear();
    m.lobbyText = null;
    this.requestLobbies();
  }

  // A watched racer that is out of the race (or a race that ended) moves its spectators on.
  syncSpectators() {
    const live = this.watchable();
    for (const m of this.members) if (m.watch && !live.includes(m.watch)) this.watchNext(m, 1);
  }

  // Never lets an error reach the racer's own game.
  framePresented(racer, addr) {
    this.gameLayer(racer, racer.game, addr);
    if (racer.result) return;       // already out: its spectators were moved on when the result was recorded
    // A racer who just finished presents its end screen (a win, before any sleep): record the
    // finish now and move spectators on, so they never see the end screen.
    try {
      if (racer.game.endState !== null || racer.game.stats().state !== GAME.PLAY) {
        this.recordResult(racer);
        this.syncSpectators();
        return;
      }
      const now = performance.now(), mem = racer.game.mem, b = display.readBlock(mem, addr);
      const n = 4 + b.rows * b.cols, delayed = this.spectateDelayMs > 0;
      const last = racer.frames[racer.frames.length - 1] || racer.shown;
      // Only delayed frames are kept; without a delay one buffer per racer holds the latest.
      const snap = !delayed && last && last.snap.length === n ? last.snap : new Uint16Array(n);
      if (addr + n <= mem.length) snap.set(mem.subarray(addr, addr + n));
      else for (let i = 0; i < n; i++) snap[i] = mem[(addr + i) & 0xFFFF];
      // Delayed frames keep their tiles whenever a browser could turn up to watch them.
      const layer = (this.spectateDelayMs && this.web && this.canSprite) || this.members.some(m => m !== racer && this.wantsSprites(m)) ? tileLayer(racer.game, mem, addr) : null;
      if (!delayed) racer.shown = { at: now, snap, layer };
      else {
        if (!last || !sameFrame(last, snap, layer)) racer.frames.push({ at: now, snap, layer });   // a still screen costs nothing
        let due = null;
        while (racer.frames.length && racer.frames[0].at <= now - this.spectateDelayMs) due = racer.frames.shift();
        if (!due) return;
        racer.shown = due;
      }
    } catch (e) {
      console.error(`[versus] spectator frame for ${racer.name}: ${e.message}`);
      return;
    }
    for (const m of this.members) if (m.watch === racer) this.drawSpectatorFrame(m);
  }

  // Every spectator draw goes through here: a failing spectator terminal cannot break
  // a racer's game or the room's bookkeeping for anyone else.
  spectatorWrite(m, draw) {
    try { const out = draw(); if (out) m.conn.write(out); }
    catch (e) { console.error(`[versus] spectator view for ${m.name}: ${e.message}`); }
  }

  drawSpectatorFrame(m) {
    if (!m.watch || !m.watch.shown) return;
    this.spectatorWrite(m, () => display.presentToAnsi(m.watch.shown.snap, 0, m.specPrev, styleOf(m)));
    this.sendLayer(m, m.watch.shown.layer);
  }

  paintSpectator(m) {
    m.specPrev.clear();
    m.bar = null;
    this.sendLayer(m, null);
    this.spectatorWrite(m, () => '\x1b[?25l' + display.fillCanvasAnsi(m.conn.rows, m.conn.cols, styleOf(m)));
    this.drawSpectatorFrame(m);
    this.drawSpectatorHud(m);
  }

  spectatorHudText(m, width = NEED_COLS) {
    const r = this.standings().find(x => x.name === m.watch.name) || { depth: 0, outcome: 'racing' };
    return T.spectating(m.watch.name, r, this.spectateDelayMs).slice(0, width);
  }

  drawSpectatorHud(m) {
    const { rows, cols } = m.conn, style = styleOf(m);
    if (rows < HUD_ROW || !m.watch) return;
    const width = Math.min(cols, NEED_COLS);
    this.spectatorWrite(m, () => { this.drawBar(m, m.watch, this.spectatorHudText(m, width), width, style); });
  }

  // ---- drawing ----------------------------------------------------------------
  // Lobby redraws are coalesced (bursts of joins / ready toggles draw once) and
  // skipped when a member's lobby text has not changed.
  requestLobbies() {
    if (this.redrawTimer) return;
    this.redrawTimer = setTimeout(() => { this.redrawTimer = null; this.drawLobbies(); }, 30);
  }

  drawLobbies() { for (const m of this.members) if (!m.game && !m.watch && !m.show) this.drawLobby(m); }

  drawLobby(m) {
    this.sendLayer(m, null);
    const { rows, cols } = m.conn, style = styleOf(m);
    const lines = m.view === 'board' ? this.boardLines(m) : m.view === 'chronicle' ? this.chronicleLines(cols - 4) : m.view === 'replays' ? this.replayLines(m) : m.ballot ? this.ballotLines(m) : this.lobbyLines(m);
    const key = `${rows}x${cols} ${m.glyphs} ${m.palette}\n${lines.join('\n')}`;
    if (key === m.lobbyText) return;
    m.lobbyText = key;
    m.bar = null;
    const sgr = display.canvasSgr(style);
    const accent = display.ansiSgr(11, 0, style, ';1');
    let out = '\x1b[?25l' + display.fillCanvasAnsi(rows, cols, style);
    lines.slice(0, Math.max(1, rows - 1)).forEach((line, i) => {
      out += `\x1b[${i + 2};3H${i === 0 ? accent : sgr}${this.tint(line.slice(0, Math.max(0, cols - 4)), m)}`;
    });
    m.conn.write(out + sgr);
  }

  // The look sample in a lobby line: each run of map symbols between T.sampleMark characters is drawn in its
  // game color with the viewer's own glyph pack and palette. The marks take no column.
  tint(line, m) {
    if (!line.includes(T.sampleMark)) return line;
    if (m.conn.cols < NEED_COLS) return line.split(T.sampleMark).join('');
    const style = styleOf(m), pack = display.GLYPH_PACKS[m.glyphs];
    return line.split(T.sampleMark).map((part, i) => (i === 1
      ? T.sample.map(([code, fg, bg]) => display.ansiSgr(fg, bg || 0, style) + pack[code]).join('') + display.canvasSgr(style) : part)).join('');
  }

  lobbyLines(m) {
    const { rows, cols } = m.conn;
    const lines = [T.title, ''];
    for (const p of T.pitch) lines.push(p);
    lines.push('');
    if (rows < NEED_ROWS || cols < NEED_COLS) lines.push(T.tooSmall(cols, rows), '');
    const inRace = this.phase === 'race' && this.race;
    if (inRace) {
      lines.push(T.liveHeader);
      for (const r of this.standings()) lines.push(`  ${r.place}. ${T.standing(r)}`);
      if (this.race.chassis || this.race.mods) lines.push(T.setupNow(this.race));
      lines.push('');
    }
    lines.push(T.playersHeader(this.members.length));
    for (const p of this.members) {
      const tag = p.game ? T.racing : p.watch ? T.watching : p.show ? T.replaying : (p.ready ? T.ready : T.notReady);
      lines.push(`  ${p === m ? '>' : ' '} ${p.name.padEnd(13)}${tag}${p === m ? ` ${T.you}  ${T.keyTag(m.keys)}  ${T.lookTag(m.glyphs, m.palette)}` : ''}`);
    }
    const keysAt = lines.length;    // the viewer's key map goes under the player list, room permitting
    lines.push('');
    if (!inRace) lines.push(this.daily ? T.seedDaily(utcDate(this.now())) : this.custom !== null ? T.seedCustom(this.custom) : this.rematch && this.lastRace ? T.seedRematch(this.lastRace.seed) : T.seedRandom);
    if (!inRace && this.sprint) lines.push(T.sprintOn(SPRINT_DEPTH));
    if (!inRace) lines.push(this.daily ? T.setupDaily : T.setupLine(this.setup()));
    if (this.phase === 'countdown') lines.push(T.countdown(Math.max(1, Math.ceil((this.countdownEnds - Date.now()) / 1000))));
    else if (!inRace && this.autoStartAt) lines.push(T.autoStart(Math.max(1, Math.ceil((this.autoStartAt - Date.now()) / 1000))));
    else if (!inRace) lines.push(T.needAll);
    // Post-race table: one header and a row per racer (8 racers still fit in 31 rows).
    const last = this.lastResults && !inRace ? ['', T.lastHeader(this.lastRace), T.resultsHead, ...this.lastResults.map(r => T.resultsRow(r))] : [];
    const keys = ['', T.keyScheme[m.keys], T.lookLine()];
    const chat = this.chat.length ? ['', ...this.chat.map(c => `  ${T.chatLine(c.name, c.text)}`)] : [];
    const tail = ['', m.typing !== null ? T.chatPrompt(m.typing) : m.seedBuf !== null ? T.seedPrompt(m.seedBuf) : inRace && !m.game ? T.waitingKeys : this.lastRace ? T.lobbyKeysRematch : T.lobbyKeys];
    // Too tall for the window: the key map goes first (the viewer's row still names the scheme), then a blank line,
    // then the last race's lower places (the chronicle has them all), then old chat.
    const fits = () => lines.length + keys.length + last.length + chat.length + tail.length <= Math.max(1, rows - 1);
    if (!fits()) keys.length = 0;
    if (!fits()) lines.splice(1 + T.pitch.length + 1, 1);   // the blank line under the pitch (no key map: keysAt no longer matters)
    while (!fits() && last.length > 4) last.pop();
    while (!fits() && chat.length > 2) chat.splice(1, 1);
    lines.splice(keysAt, 0, ...keys);
    return [...lines, ...last, ...chat, ...tail];
  }

  // The race setup vote page.
  ballotLines(m) {
    const s = this.setup();
    const lines = [T.ballotTitle, '', T.ballotChassis];
    T.chassis.forEach((c, i) => lines.push(T.ballotRow(i + 1, c, s.chassisVotes[i], m.vote.chassis === i, !this.daily && s.chassis === i)));
    lines.push('', T.ballotRules);
    T.rules.forEach((r, i) => lines.push(T.ballotRow(i + 1 + CHASSIS, r, s.ruleVotes[i], !!(m.vote.mods >> i & 1), !!(s.mods >> i & 1))));
    lines.push('', T.ballotVoters(s.voters, this.members.some(p => p.ready)), this.daily ? T.setupDaily : T.ballotResult(s));
    if (this.phase === 'countdown') lines.push(T.countdown(Math.max(1, Math.ceil((this.countdownEnds - Date.now()) / 1000))));
    else if (this.autoStartAt) lines.push(T.autoStart(Math.max(1, Math.ceil((this.autoStartAt - Date.now()) / 1000))));
    lines.push('', T.ballotKeys);
    return lines;
  }

  // Today's daily board for this build, and the viewer's own profile.
  boardLines(m) {
    const date = utcDate(this.now());
    const seed = dailySeed(date);
    const lines = [T.boardTitle(date, seed), ''];
    let entries = [];
    try { if (this.store) entries = this.store.board(date, this.buildId, seed).entries; } catch (e) { console.error(`[versus] could not read the daily board: ${e.message}`); }
    if (!entries.length) lines.push(T.boardEmpty);
    entries.slice(0, BOARD_ROWS).forEach((e, i) => lines.push(`  ${String(i + 1).padStart(2)}. ${T.boardEntry(e)}${e.fp === m.fp ? ' ' + T.you : ''}`));
    const mine = m.fp ? entries.findIndex(e => e.fp === m.fp) : -1;
    if (mine >= BOARD_ROWS) lines.push(`  ${String(mine + 1).padStart(2)}. ${T.boardEntry(entries[mine])} ${T.you}`);
    lines.push('');
    if (!m.fp) lines.push(T.guest);
    else if (!this.store) lines.push(T.noStore);
    else lines.push(T.profile(this.store.profile(m.fp)));   // profiles were read (and checked) at startup
    lines.push('', T.viewKeys);
    return lines;
  }

  // The last race, racer by racer: splits, final loadout, how it ended.
  chronicleLines(width) {
    const lines = [T.chronicleTitle(this.lastRace), ''];
    if (!this.lastResults) lines.push(T.chronicleEmpty);
    for (const r of this.lastResults || []) {
      const c = r.chronicle || { loadout: [], splits: [], salvaged: 0, lost: 0, recycled: 0 };
      // 3 lines each (8 racers fit in 30 rows); each line fits the width on its own.
      lines.push(T.chronicleHead(r, c, width).slice(0, width));
      lines.push(`   ${T.splits(c.splits, r.ms, width - 3, (this.lastRace && this.lastRace.sprint) || FULL_DEPTH)}`.slice(0, width));
      lines.push(`   ${T.loadout(c.loadout, width - 3)}`.slice(0, width));
    }
    lines.push('', T.viewKeys);
    return lines;
  }

  // Rival line, at most `width` chars: every rival keeps its full status; the
  // space left after statuses and separators is shared out as name width, and
  // if any two names shorten to the same label, labels end in racer numbers
  // instead of last letters (ro1, ro2, ...), so seven rivals fit in 100 columns.
  // The head shows m's own place. The newest rival event of the last TICKER_MS ends the line
  // when it fits with every name kept to at least 4 chars (with the place-only head), else in
  // its short form, else not at all. The head says RIVALS too, and a racer with a best run on
  // this course gets its split difference after the place, only when that costs no name chars (the split first).
  hudText(m, width = NEED_COLS, now = performance.now()) {
    const rows = this.standings();
    const me = rows.find(r => r.name === m.name);
    const rivals = rows.filter(r => r.name !== m.name);
    const delta = this.pbDelta(m, now), pb = delta === null ? '' : `${T.hudPb(delta)}  `;
    if (!rivals.length) return ` ${pb || `${T.hudLabel}  `}${T.hudNone}`.slice(0, width);
    const sep = ' | ';
    const tails = rivals.map(r => T.hudCell({ ...r, name: '' }));
    const longest = Math.max(...rivals.map(r => r.name.length));
    const nameW = (head, extra) => Math.floor((width - head.length - sep.length * (rivals.length - 1) - tails.reduce((n, t) => n + t.length, 0) - extra) / rivals.length);
    const min = Math.min(4, longest);
    const heads = me ? [T.hudHeadShort(me.place, rows.length), T.hudHead(me.place, rows.length)] : [T.hudLabel, T.hudLabel];
    const events = (this.race && this.race.events) || [];
    const ev = [...events].reverse().find(e => e.name !== m.name && now - e.at < TICKER_MS);
    const tickers = ev ? [`  ${T.hudEvent(ev)}`, `  ${T.hudEventShort(ev)}`] : [];
    const [short, long] = heads.map(h => ` ${h}  `);
    const ticker = tickers.find(t => nameW(short, t.length) >= min) || '';
    const free = h => nameW(h, ticker.length) >= Math.min(nameW(short, ticker.length), longest);
    const head = [...(pb ? [long + pb, short + pb] : []), long].find(free) || short;
    const w = Math.max(1, nameW(head, ticker.length));
    const labels = rivals.map(r => shorten(r.name, w));
    // Any clash: every label ends in its racer number (1..8, unique), so all differ.
    const order = this.race ? this.race.racers.map(x => x.name) : [];
    const clash = new Set(labels).size < labels.length;
    const cells = rivals.map((r, i) => {
      let l = labels[i];
      if (clash) { const n = String(order.indexOf(r.name) + 1); l = l.slice(0, Math.max(0, w - n.length)) + n; }
      return T.hudCell({ ...r, name: l });
    });
    return (head + cells.join(sep) + ticker).slice(0, width);
  }

  drawHud(m) {
    const { rows, cols } = m.conn, style = styleOf(m);
    if (rows < HUD_ROW) return;
    const width = Math.min(cols, NEED_COLS);
    this.drawBar(m, m.game, this.hudText(m, width), width, style);
  }

  // Row 31 under the screen of `owner` (a game, or the racer m watches): sent only when it would look different.
  drawBar(m, owner, text, width, style) {
    const out = `\x1b7\x1b[${HUD_ROW};1H${display.ansiSgr(15, 3, style)}${text.slice(0, width).padEnd(width)}${display.canvasSgr(style)}\x1b8`;
    if (m.bar && m.bar.owner === owner && m.bar.repaints === owner.repaints && m.bar.out === out) return;
    m.bar = { owner, repaints: owner.repaints, out };
    m.conn.write(out);
  }
}

module.exports = { Room, NEED_ROWS, NEED_COLS, MAX_ROWS, MAX_COLS };
