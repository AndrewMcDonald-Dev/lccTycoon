'use strict';
// The map as sprites for browser clients: which tile, robot or part each map cell of a presented frame shows.
// It says no more than the frame does. Tiles come from cells the player knows (FOV_KNOWN), reduced to the
// first render kind that draws as the same cell; robots only from FOV_VISIBLE tiles that show the robot's
// glyph. A cell that belongs to an overlay is TEXT, one with another glyph on a known tile is GLYPH: the
// client then draws the character from the terminal text it gets anyway.
//
// tileLayer(game, mem, addr) -> { band, cells: Int32Array(MAP_W * MAP_H) }, or null when the frame has no map
// (title and end screens). One cell:
//   bits 0-5  tile: 0 TEXT, 63 unknown (dark), else render kind + 1 (RK_*, games/scrap/src/defs.ap)
//   bit  6    in sight now (else remembered)
//   bits 7-9  on it: OVER.*       bits 10-13  robot type 1-11, or part kind 1-5 (PK_*, 5 = scrap)
//   bit  14   elite   bit 15  stunned or spoofed   bit 16  armed, each while its background shows   bit 17  the cell has a background color
//   bit  18   under the look cursor, or the robot being aimed at

const TEXT = 0, DARK = 63;
const OVER = { NONE: 0, PLAYER: 1, ROBOT: 2, ITEM: 3, WRECK: 4, GHOST: 5, GLYPH: 6 };
const NEEDED = ['VIEW_ROW', 'VIEW_COL', 'MAP_W', 'MAP_H', 'MAP_SHIFT', 'FOV_VISIBLE', 'FOV_KNOWN', 'RK_SHIFT', 'RK_COUNT', 'RK_LAST', 'BAND_SLAG_MIN', 'BAND_CONDUIT_MIN',
  'MODE_HELP', 'MODE_HELP2', 'MODE_HELP3', 'MODE_LOG', 'OVL_HELP_ROW', 'OVL_HELP_COL', 'OVL_HELP_ROWS', 'OVL_HELP_COLS', 'OVL_LOG_ROW', 'OVL_LOG_COL', 'OVL_LOG_ROWS', 'OVL_LOG_COLS',
  'BANNER_COL', 'BANNER_W', 'MAX_ENEMIES', 'ENEMY_SIZE', 'E_TYPE', 'E_X', 'E_Y', 'E_FLAGS', 'EF_ELITE', 'EF_STUNNED', 'EF_SPOOF', 'EF_ARMED', 'GL_WRECK', 'GAME_PLAY', 'MODE_MAP', 'MODE_LOOK', 'MODE_TARGET',
  'A_ELITE_BG', 'A_STUN_BG', 'A_ARMED_BG', 'A_VFX_BLAST', 'MAX_ITEMS', 'ITEM_SIZE', 'I_PART', 'I_X', 'I_Y'];
const PARTS = '=*/&~';                // GL_PROP, GL_POWER, GL_WEAPON, GL_UTIL, GL_SCRAP
const ETYPE_SIZE = 16, ET_CELL = 1;

// RK table index -> the first one drawn as the same cell, per band table and fov block.
const canon = new WeakMap();
function sameLook(g, tbl) {
  const D = g.opts.build.defines;
  let byTable = canon.get(g.opts.build);
  if (!byTable) canon.set(g.opts.build, byTable = new Map());
  if (!byTable.has(tbl)) {
    const map = new Uint8Array(4 * D.RK_COUNT);
    for (let f = 0; f < 4; f++) {
      const at = tbl + f * D.RK_COUNT, first = new Map();
      for (let k = 0; k <= D.RK_LAST; k++) { const w = g.mem[at + k]; if (!first.has(w)) first.set(w, k); map[f * D.RK_COUNT + k] = first.get(w); }
    }
    byTable.set(tbl, map);
  }
  return byTable.get(tbl);
}

function usable(build) {
  return NEEDED.every(k => Number.isInteger(build.defines[k]))
    && ['ren_tbl_slag', 'ren_tbl_conduit', 'ren_tbl_intake', 'st_fov', 'st_rmap', 'st_enemies', 'act_types', 'st_banner', 'st_look_x', 'st_look_y', 'st_target', 'st_items'].every(k => build.symbols[k] != null);
}

// g: a RaceGame; mem/addr: the display block as sent to this viewer (with ghosts, if it has any);
// into: an earlier layer's cells to overwrite, or none.
function tileLayer(g, mem, addr, into) {
  const D = g.opts.build.defines, S = g.sym, live = g.mem;
  if (!D || g.peek('st_game_state') !== D.GAME_PLAY) return null;
  const cols = mem[addr], W = D.MAP_W, H = D.MAP_H;
  const depth = g.peek('st_depth'), band = depth >= D.BAND_SLAG_MIN ? 0 : depth >= D.BAND_CONDUIT_MIN ? 1 : 2;
  const tbl = S[['ren_tbl_slag', 'ren_tbl_conduit', 'ren_tbl_intake'][band]], look = sameLook(g, tbl);
  const cells = into ? into.fill(0) : new Int32Array(W * H);
  const mode = g.peek('st_mode'), player = (g.peek('st_py') << D.MAP_SHIFT) | g.peek('st_px');
  const help = mode === D.MODE_HELP || mode === D.MODE_HELP2 || mode === D.MODE_HELP3;
  const box = help ? [D.OVL_HELP_ROW, D.OVL_HELP_COL, D.OVL_HELP_ROWS, D.OVL_HELP_COLS] : mode === D.MODE_LOG ? [D.OVL_LOG_ROW, D.OVL_LOG_COL, D.OVL_LOG_ROWS, D.OVL_LOG_COLS]
    : null;
  const covers = ([r, c, h, w], row, col) => row >= r && row < r + h && col >= c && col < c + w;
  const banner = mode === D.MODE_MAP && g.peek('st_banner') > 0 ? [D.VIEW_ROW, D.BANNER_COL - 1, 1, D.BANNER_W + 2] : null;
  const robots = new Map();
  for (let i = 0; i < D.MAX_ENEMIES; i++) {
    const e = S.st_enemies + i * D.ENEMY_SIZE;
    if (live[e + D.E_TYPE]) robots.set((live[e + D.E_Y] << D.MAP_SHIFT) | live[e + D.E_X], e);
  }
  const items = new Set();              // a tracer is a '/' too: a part is told only where one lies
  for (let i = 0; i < D.MAX_ITEMS; i++) {
    const at = S.st_items + i * D.ITEM_SIZE;
    if (live[at + D.I_PART]) items.add((live[at + D.I_Y] << D.MAP_SHIFT) | live[at + D.I_X]);
  }
  let aim = -1;
  if (mode === D.MODE_LOOK) aim = (g.peek('st_look_y') << D.MAP_SHIFT) | g.peek('st_look_x');
  else if (mode === D.MODE_TARGET && g.peek('st_target') < D.MAX_ENEMIES) {   // -1 (0xFFFF): no target
    const e = S.st_enemies + g.peek('st_target') * D.ENEMY_SIZE, at = (live[e + D.E_Y] << D.MAP_SHIFT) | live[e + D.E_X];
    if (live[S.st_fov + at] & D.FOV_VISIBLE) aim = at;
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y << D.MAP_SHIFT) | x, row = D.VIEW_ROW + y, col = D.VIEW_COL + x;
    if ((box && covers(box, row, col)) || (banner && covers(banner, row, col))) continue;   // TEXT
    const cell = mem[(addr + 4 + row * cols + col) & 0xFFFF], glyph = cell & 0xFF, fov = live[S.st_fov + i] & 3;
    const blank = glyph === 0 || glyph === 32;
    let v = (cell >>> 12 ? 1 << 17 : 0) | (i === aim ? 1 << 18 : 0);
    if (!(fov & D.FOV_KNOWN) && !(fov & D.FOV_VISIBLE)) { cells[i] = v | DARK | (blank ? 0 : (i === player && glyph === 64 ? OVER.PLAYER : OVER.GLYPH) << 7); continue; }
    const at = (fov << D.RK_SHIFT) + live[S.st_rmap + i], bare = live[tbl + at];
    const seen = !!(fov & D.FOV_VISIBLE), robot = robots.get(i);
    v |= (look[at] + 1) | (seen ? 1 << 6 : 0);
    let over = OVER.NONE, id = 0;
    if (i === player && glyph === 64) over = OVER.PLAYER;
    else if (seen && robot !== undefined && glyph === (live[S.act_types + (live[robot + D.E_TYPE] - 1) * ETYPE_SIZE + ET_CELL] & 0xFF)) {
      over = OVER.ROBOT; id = live[robot + D.E_TYPE];
      const f = live[robot + D.E_FLAGS], bg = cell & 0xF000;
      v |= (f & D.EF_ELITE && bg === D.A_ELITE_BG ? 1 << 14 : 0) | (f & (D.EF_STUNNED | D.EF_SPOOF) && bg === D.A_STUN_BG ? 1 << 15 : 0) | (f & D.EF_ARMED && bg === D.A_ARMED_BG ? 1 << 16 : 0);
    } else if ((cell & 0xFFF) === (bare & 0xFFF)) over = OVER.NONE;
    else if (mem !== live && glyph === 64) over = OVER.GHOST;
    else if (seen && glyph === D.GL_WRECK) over = OVER.WRECK;
    else if (items.has(i) && PARTS.includes(String.fromCharCode(glyph)) && cell !== (42 | D.A_VFX_BLAST)) { over = OVER.ITEM; id = PARTS.indexOf(String.fromCharCode(glyph)) + 1; }
    else if (glyph !== (bare & 0xFF)) over = OVER.GLYPH;
    cells[i] = v | over << 7 | id << 10;
  }
  return { band, cells };
}

// What changed since `prev` (cells of the last layer sent, or null): [index, cell, ...]
function layerDiff(prev, cells) {
  const d = [];
  for (let i = 0; i < cells.length; i++) if (!prev || prev[i] !== cells[i]) d.push(i, cells[i]);
  return d;
}

module.exports = { tileLayer, layerDiff, usable, OVER, TEXT, DARK };
