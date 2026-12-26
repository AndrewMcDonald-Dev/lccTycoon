'use strict';
// "Text-mode video" extension for LCC+ — the project's one addition to the ISA.
//
//   present rN      ; trap 0xF0. rN = address of a display block:
//
//   word 0: cols (1..200)     word 1: rows (1..100)
//   word 2: top row on the terminal (0-based)   word 3: left column
//   word 4 .. 4+cols*rows-1: cells, row-major
//
// Cell word:  bits 0-7  glyph (code page 437: 32-126 ASCII, 176-178 shades,
//                       179-218 box drawing, 219-223 blocks, 0 = space)
//             bits 8-11 foreground color, bits 12-15 background color
//             (0 black 1 red 2 green 3 yellow 4 blue 5 magenta 6 cyan 7 white,
//              8-15 = bright versions). Attribute byte 0 = terminal default colors.
//
// One `present` copies the whole block to the screen (only changed cells are
// redrawn in a real terminal), so games build frames in memory and present once.

const TRAP_PRESENT = 0x00F0;

// CP437 -> Unicode for 0..255 (0 rendered as space).
const CP437 =
  ' ☺☻♥♦♣♠•◘○◙♂♀♪♫☼►◄↕‼¶§▬↨↑↓→←∟↔▲▼' +
  ' !"#$%&\'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~⌂' +
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀' +
  'αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';
const GLYPHS = Array.from(CP437);
if (GLYPHS.length !== 256) throw new Error(`CP437 table has ${GLYPHS.length} entries`);

// ---- glyph packs: how a real terminal shows the 256 codes -----------------------
// Headless frames and tests always use cp437. Every entry is one column wide.
//   cp437    the characters of code page 437
//   ascii    7-bit only: walls '#', lines '-' '|', and a character of its own for each map symbol
//   unicode  code page 437 with the map symbols swapped for clearer signs of unambiguous width
// Codes 32-126 are the same in every pack (prose uses them).
const setGlyphs = (base, map) => { const g = base.slice(); for (const [from, to] of Object.entries(map)) g[GLYPHS.lastIndexOf(from)] = to; return g; };
const ASCII = (() => {
  const plain = { Ç: 'C', ç: 'c', Ñ: 'N', ñ: 'n', Æ: 'A', æ: 'a', ß: 'B', '¢': 'c', '£': 'L', '¥': 'Y', '₧': 'P', 'ª': 'a', 'º': 'o', '¿': '?', '¡': 'i', '«': '<', '»': '>',
    α: 'a', Γ: 'G', π: 'n', Σ: 'S', σ: 'o', µ: 'u', τ: 't', δ: 'd', '∞': '8', ε: 'e', '±': '+', '≥': '>', '≤': '<', '÷': '/', '√': 'V', 'ⁿ': 'n', '²': '2', '½': '2', '¼': '4' };
  const g = GLYPHS.map((ch, i) => {
    if (ch.codePointAt(0) < 127) return ch;
    if (i >= 179 && i <= 218) return ch === '─' ? '-' : ch === '│' ? '|' : '#';   // box drawing: every wall joint is '#'
    return plain[ch] || (/^[a-z]$/i.test(ch.normalize('NFD')[0]) ? ch.normalize('NFD')[0] : '?');
  });
  return setGlyphs(g, {
    '█': '#', '▓': '#', '▄': '#', '▀': '#', '▌': '#', '▐': '#', '■': '#', '░': '-', '▒': '"',
    '·': '.', '∙': '.', '°': '.', '•': '.', '◘': '.', '○': 'o', '◙': 'o',
    '≈': '}', '≡': '!', '∩': '(', '┼': '_', '▼': 'v', '╪': ']', 'ƒ': '?', '⌂': '^', 'Ω': 'O', 'φ': 'i', 'Θ': '0',
    '▲': '^', '►': '>', '◄': '<', '↑': '^', '↓': 'v', '→': '>', '←': '<', '↔': '-', '↕': '|', '↨': '|', '∟': 'L', '▬': '-',
    '☺': '@', '☻': '@', '♥': '*', '♦': '*', '♣': '*', '♠': '*', '♂': 'o', '♀': 'o', '♪': 'd', '♫': 'd', '☼': '*', '‼': '!', '¶': 'P', '§': 'S',
    '⌐': '-', '¬': '-', '⌠': '|', '⌡': '|' });
})();
const GLYPH_PACKS = {
  cp437: GLYPHS,
  ascii: ASCII,
  unicode: setGlyphs(GLYPHS, { '·': '⋅', '°': '∘', '≈': '≋', '≡': '⌁', '∩': '⋂', '▼': '▿', 'ƒ': '⌥', '⌂': '⌸', 'Ω': '⊞', 'φ': '⊸', 'Θ': '⊗' }),
};

function sgrFor(attr) {
  if (!attr) return '';
  const fg = attr & 0xF;
  const bg = (attr >> 4) & 0xF;
  return `${fg < 8 ? 30 + fg : 90 + fg - 8};${bg < 8 ? 40 + bg : 100 + bg - 8}`;
}

// Precomputed SGR strings for all 256 (bg<<4 | fg) attribute bytes.
const SGR_TABLE = Array.from({ length: 256 }, (_, a) => sgrFor(a));

// Self-contained 16-color RGB palette for interactive terminal play.
// Keeps games consistent regardless of the user's terminal theme and ensures an
// explicit opaque background (never terminal default / see-through).
// Dark colors 1..6 use brighter foregrounds (legible on the dark canvas, e.g.
// remembered tiles in blue) and deeper backgrounds (high contrast under bright
// text, target highlights, ride symbols, and visible FG_BLUE-on-BG_BLUE water).
const FG_PALETTE = [
  [ 17,  19,  26], // 0  black    #11131a (dark ink on bright bars/cursors)
  [224,  82,  82], // 1  red      #e05252
  [ 68, 179,  96], // 2  green    #44b360
  [217, 168,  62], // 3  yellow   #d9a83e
  [ 86, 138, 224], // 4  blue     #568ae0
  [189,  98, 217], // 5  magenta  #bd62d9
  [ 64, 184, 196], // 6  cyan     #40b8c4
  [202, 208, 220], // 7  white    #cad0dc (default text)
  [120, 130, 150], // 8  gray     #788296 (dim text, empty bars)
  [255, 102, 102], // 9  bred     #ff6666
  [ 98, 232, 120], // 10 bgreen   #62e878
  [255, 219,  77], // 11 byellow  #ffdb4d
  [108, 180, 255], // 12 bblue    #6cb4ff
  [242, 124, 255], // 13 bmagenta #f27cff
  [ 94, 232, 238], // 14 bcyan    #5ee8ee
  [245, 247, 255], // 15 bwhite   #f5f7ff
];

const BG_PALETTE = [
  [ 17,  19,  26], // 0  black    #11131a (opaque canvas; avoids #000000 so transparent terms keep it solid)
  [122,  30,  36], // 1  red      #7a1e24
  [ 28,  92,  48], // 2  green    #1c5c30
  [ 96,  68,  16], // 3  yellow   #604410
  [ 28,  58, 114], // 4  blue     #1c3a72
  [ 92,  32, 110], // 5  magenta  #5c206e
  [ 24,  88,  98], // 6  cyan     #185862
  [202, 208, 220], // 7  white    #cad0dc (help bar)
  [ 72,  79,  94], // 8  gray     #484f5e
  [204,  58,  58], // 9  bred     #cc3a3a
  [ 48, 158,  74], // 10 bgreen   #309e4a
  [245, 204,  66], // 11 byellow  #f5cc42 (cursor / CTA)
  [ 58, 116, 204], // 12 bblue    #3a74cc
  [178,  68, 198], // 13 bmagenta #b244c6
  [ 78, 214, 224], // 14 bcyan    #4ed6e0 (selected menu row)
  [245, 247, 255], // 15 bwhite   #f5f7ff
];

// Fixed xterm-256 indices (all in 16..255, never 0..15) for 256-color-only terminals.
const FG_256 = [233, 167, 71, 179, 68, 134, 74, 252, 102, 203, 78, 221, 75, 213, 81, 231];
const BG_256 = [233, 88, 22, 58, 18, 53, 23, 252, 239, 167, 71, 221, 68, 134, 80, 231];

// Nearest xterm-256 color (cube and gray ramp, never the 16 theme colors) of an RGB triple.
function nearest256([r, g, b]) {
  const cube = v => (v < 48 ? 0 : v < 115 ? 1 : Math.min(5, Math.floor((v - 35) / 40)));
  const level = i => (i ? 55 + 40 * i : 0);
  const dist = (x, y, z) => (x - r) ** 2 + (y - g) ** 2 + (z - b) ** 2;
  const [i, j, k] = [cube(r), cube(g), cube(b)];
  const n = Math.max(0, Math.min(23, Math.round(((r + g + b) / 3 - 8) / 10))), gray = 8 + 10 * n;
  return dist(gray, gray, gray) < dist(level(i), level(j), level(k)) ? 232 + n : 16 + 36 * i + 6 * j + k;
}
const hexRgb = list => list.split(' ').map(h => [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)));

// ---- palettes --------------------------------------------------------------------
// fg / bg: RGB per color code; fg256 / bg256: the same for 256-color terminals; fg16 / bg16: which of the
// terminal's own 16 colors stands in when it has no others (identity when absent).
//   default        the palette above
//   high-contrast  black canvas, bright text: every foreground at least 7:1 on it
//   colorblind     green -> teal, red -> orange, spread in brightness: bars, tiers, hazards and backgrounds stay
//                  apart in simulated deuteranopia and protanopia (tools/selftest.js measures it)
const palette = (fg, bg, rest = {}) => ({ fg, bg, fg256: fg.map(nearest256), bg256: bg.map(nearest256), ...rest });
const PALETTES = {
  default: { fg: FG_PALETTE, bg: BG_PALETTE, fg256: FG_256, bg256: BG_256 },
  'high-contrast': palette(
    hexRgb('000000 ff8a80 6fe07f ffc940 8ab4ff f09cff 40d8e8 ffffff b4b8c4 ff9a9a 80ff90 fff04a a0ccff ffb0ff 80ffff ffffff'),
    hexRgb('000000 9c0000 005a10 5c4000 0030a0 700080 005464 ffffff 484848 ff8080 60e070 ffe840 80b8ff f090ff 60f0f0 ffffff'),
    { fg16: [0, 9, 10, 11, 12, 13, 14, 15, 7, 9, 10, 11, 12, 13, 14, 15] }),
  colorblind: palette(
    hexRgb('11131a fa5c1c 4daba3 e2d119 776bff b894c2 678897 d8dde6 818ac9 f95300 2daa76 f5fc9e 7d89c7 a066da a2c3ff f5f7ff'),
    hexRgb('11131a 8a6c04 0d4a2f 5b4525 000ac6 280062 00364d cfd5e0 457598 ef5833 00dbca ffff1c 78b1e2 d2a4d4 4aacfe f5f7ff'),
    { fg16: [0, 3, 6, 11, 4, 5, 6, 7, 8, 9, 14, 11, 12, 13, 15, 15], bg16: [0, 1, 6, 3, 4, 5, 6, 7, 8, 9, 14, 11, 12, 13, 14, 15] }),
};

const DEFAULT_FG = 7;
const DEFAULT_BG = 0;

function detectColorMode(env = process.env) {
  const override = (env.LCC_COLOR_MODE || '').toLowerCase();
  if (override === 'truecolor' || override === '256' || override === 'ansi') return override;
  const term = env.TERM || '';
  if (term === 'dumb' || term === 'linux') return 'ansi';
  if (env.TERM_PROGRAM === 'Apple_Terminal' && !/truecolor|24bit/i.test(env.COLORTERM || '')) return '256';
  return 'truecolor';
}

// How one terminal is drawn. Everything below takes a color mode ('truecolor' | '256' | 'ansi') or a
// style { colorMode, glyphs, palette } naming a glyph pack and a palette; unknown or missing names mean the defaults.
const own = (o, k, dflt) => (Object.prototype.hasOwnProperty.call(o, k) ? k : dflt);
function resolveStyle(style) {
  const s = typeof style === 'string' ? { colorMode: style } : style || {};
  return { colorMode: s.colorMode === '256' || s.colorMode === 'ansi' ? s.colorMode : 'truecolor', glyphs: own(GLYPH_PACKS, s.glyphs, 'cp437'), palette: own(PALETTES, s.palette, 'default') };
}

function ansiSgr(fg, bg, style = 'truecolor', extra = '') {
  const { colorMode: mode, palette: name } = resolveStyle(style);
  const pal = PALETTES[name];
  if (mode === 'ansi') {
    if (pal.fg16) fg = pal.fg16[fg];
    if (pal.bg16) bg = pal.bg16[bg];
    const f = fg < 8 ? 30 + fg : 90 + fg - 8;
    const b = bg < 8 ? 40 + bg : 100 + bg - 8;
    return `\x1b[0${extra};${f};${b}m`;
  }
  if (mode === '256') {
    return `\x1b[0${extra};38;5;${pal.fg256[fg]};48;5;${pal.bg256[bg]}m`;
  }
  const f = pal.fg[fg];
  const b = pal.bg[bg];
  return `\x1b[0${extra};38;2;${f[0]};${f[1]};${f[2]};48;2;${b[0]};${b[1]};${b[2]}m`;
}

// ANSI SGR sequences for one palette and color mode, built once: full[bg<<4 | fg] sets everything,
// fg[i] and bg[i] change one color and leave the rest.
const sgrTables = new Map();
function sgrTable({ colorMode, palette: name }) {
  const key = `${name}/${colorMode}`;
  let t = sgrTables.get(key);
  if (!t) {
    const full = Array.from({ length: 256 }, (_, s) => ansiSgr(s & 0xF, s >> 4, { colorMode, palette: name }));
    const at = colorMode === 'ansi' ? 1 : colorMode === '256' ? 3 : 5;   // parameters of the foreground in `0;fg...;bg...`
    const part = (s, from, to) => `\x1b[${full[s].slice(2, -1).split(';').slice(from, to).join(';')}m`;
    t = { full, fg: Array.from({ length: 16 }, (_, i) => part(i, 1, 1 + at)), bg: Array.from({ length: 16 }, (_, i) => part(i << 4, 1 + at)) };
    sgrTables.set(key, t);
  }
  return t;
}

function canvasSgr(style = 'truecolor') {
  return ansiSgr(DEFAULT_FG, DEFAULT_BG, style);
}

// Paint the entire terminal viewport with explicit opaque canvas spaces so
// margins outside a game's display block never show through on transparent terminals.
function fillCanvasAnsi(rows, cols, style = 'truecolor') {
  const sgr = canvasSgr(style);
  const r = Math.max(1, rows || 30);
  const c = Math.max(1, cols || 100);
  const blank = ' '.repeat(c);
  let out = `${sgr}\x1b[2J\x1b[?7l`;
  for (let y = 1; y <= r; y++) out += `\x1b[${y};1H${blank}`;
  out += `\x1b[?7h\x1b[H${sgr}`;
  return out;
}

// Stateful ANSI SGR stream translator for raw-output games (e.g. lib/term.ap /
// lemonade) so they share the same opaque palette instead of leaking terminal
// default colors or transparency. Handles escape sequences split across writes.
function createAnsiTranslator(style = 'truecolor') {
  const pack = GLYPH_PACKS[resolveStyle(style).glyphs];
  const remap = pack === GLYPHS ? null : new Map(GLYPHS.map((ch, i) => [ch, pack[i]]));   // text a game prints itself
  let fg = DEFAULT_FG;
  let bg = DEFAULT_BG;
  let bold = false;
  let reverse = false;
  let esc = null;

  function emitStyle() {
    let efg = (bold && fg < 8) ? fg + 8 : fg;
    let ebg = bg;
    if (reverse) { const t = efg; efg = ebg; ebg = t; }
    return ansiSgr(efg, ebg, style, bold ? ';1' : '');
  }

  function translateSgr(params) {
    if (params.startsWith('?')) return `\x1b[${params}m`;
    const parts = params === '' ? [0] : params.split(';').map(p => (p === '' ? 0 : parseInt(p, 10)));
    // Preserve explicit 256-color / RGB sequences verbatim.
    if (parts.includes(38) || parts.includes(48)) return `\x1b[${params}m`;
    for (const n of parts) {
      if (Number.isNaN(n) || n === 0) { fg = DEFAULT_FG; bg = DEFAULT_BG; bold = false; reverse = false; }
      else if (n === 1) bold = true;
      else if (n === 22) bold = false;
      else if (n === 7) reverse = true;
      else if (n === 27) reverse = false;
      else if (n >= 30 && n <= 37) fg = n - 30;
      else if (n >= 90 && n <= 97) fg = n - 90 + 8;
      else if (n === 39) fg = DEFAULT_FG;
      else if (n >= 40 && n <= 47) bg = n - 40;
      else if (n >= 100 && n <= 107) bg = n - 100 + 8;
      else if (n === 49) bg = DEFAULT_BG;
    }
    return emitStyle();
  }

  return {
    reset() { fg = DEFAULT_FG; bg = DEFAULT_BG; bold = false; reverse = false; esc = null; },
    translate(str) {
      let out = '';
      for (const ch of str) {
        if (esc !== null) {
          esc += ch;
          if (esc.length === 2) {
            if (ch === '[') continue; // CSI
            out += esc;
            esc = null;
            continue;
          }
          if (esc.length > 64) { out += esc; esc = null; continue; }
          if (/[@-~]/.test(ch)) {
            if (ch === 'm') out += translateSgr(esc.slice(2, -1));
            else out += esc;
            esc = null;
          }
          continue;
        }
        if (ch === '\x1b') { esc = '\x1b'; continue; }
        out += remap && remap.has(ch) ? remap.get(ch) : ch;
      }
      return out;
    },
  };
}

class DisplayError extends Error {}

// Read a display block from memory. Returns { cols, rows, top, left, base }.
function readBlock(mem, addr) {
  const cols = mem[addr & 0xFFFF];
  const rows = mem[(addr + 1) & 0xFFFF];
  const top = mem[(addr + 2) & 0xFFFF];
  const left = mem[(addr + 3) & 0xFFFF];
  if (cols < 1 || cols > 200 || rows < 1 || rows > 100 || top > 200 || left > 400) {
    throw new DisplayError(`present: bad display block at 0x${addr.toString(16)} (cols=${cols} rows=${rows} top=${top} left=${left}); expected words [cols 1-200, rows 1-100, top, left, cells...]`);
  }
  return { cols, rows, top, left, base: (addr + 4) & 0xFFFF };
}

// Draw a block into a VTerm (headless).
function presentToVTerm(vt, mem, addr) {
  const b = readBlock(mem, addr);
  const grid = vt.grid;
  const attr = vt.attr;
  const maxC = Math.min(b.cols, vt.cols - b.left);
  let base = b.base;
  for (let r = 0; r < b.rows; r++) {
    const y = b.top + r;
    if (y >= vt.rows) break;
    const grow = grid[y];
    const arow = attr[y];
    for (let c = 0; c < maxC; c++) {
      const w = mem[(base + c) & 0xFFFF];
      const x = b.left + c;
      grow[x] = GLYPHS[w & 0xFF];
      arow[x] = SGR_TABLE[w >>> 8];
    }
    base = (base + b.cols) & 0xFFFF;
  }
  vt.dirty = true;
  return b;
}

// What a terminal already shows: the last cell word drawn at each position, -1 for unknown.
// clear() it when something else drew over the screen or the style changes.
class DrawnCells {
  constructor() { this.rows = 0; this.cols = 0; this.cells = new Int32Array(0); }
  clear() { this.cells.fill(-1); }
  fit(rows, cols) {
    if (rows <= this.rows && cols <= this.cols) return;
    const old = this.cells, oldRows = this.rows, oldCols = this.cols;
    this.rows = Math.max(rows, oldRows);
    this.cols = Math.max(cols, oldCols);
    this.cells = new Int32Array(this.rows * this.cols).fill(-1);
    for (let r = 0; r < oldRows; r++) this.cells.set(old.subarray(r * oldCols, (r + 1) * oldCols), r * this.cols);
  }
}

const MAX_GAP = 4;                    // unchanged cells reprinted between two changes: cheaper than a cursor move
const DEFAULT_ATTR = DEFAULT_FG | (DEFAULT_BG << 4);
// Attribute 0 means default colors: readable white on the opaque dark canvas.
const attrOf = w => (w >>> 8) || DEFAULT_ATTR;
const isBlank = w => (w & 0xFF) === 32 || (w & 0xFF) === 0;
// The n cells at `at` as text if the colors `cur` show them all correctly, else ''.
function textAs(mem, at, n, cur, glyphs) {
  let text = '';
  for (let i = 0; i < n; i++) {
    const w = mem[(at + i) & 0xFFFF], diff = attrOf(w) ^ cur;
    if (isBlank(w) ? diff & 0xF0 : diff) return '';
    text += glyphs[w & 0xFF];
  }
  return text;
}

// Build the ANSI string that brings a real terminal from `drawn` (a DrawnCells, updated here) to the block:
// '' when nothing changed. opts: a style { colorMode, glyphs, palette }.
function presentToAnsi(mem, addr, drawn, opts = {}) {
  const b = readBlock(mem, addr);
  drawn.fit(b.top + b.rows, b.left + b.cols);
  const cells = drawn.cells, cols = b.cols;
  let out = '';
  let sgr = null, glyphs = null;      // looked up at the first change: most frames have none
  let cur = -1;                       // the colors in force: bg<<4 | fg
  for (let r = 0; r < b.rows; r++) {
    const from = b.base + r * cols, to = (b.top + r) * drawn.cols + b.left;
    let next = -1;                    // where the cursor is in this row, or -1
    for (let c = 0; c < cols; c++) {
      const w = mem[(from + c) & 0xFFFF];
      if (cells[to + c] === w) continue;
      cells[to + c] = w;
      if (!sgr) { const style = resolveStyle(opts); sgr = sgrTable(style); glyphs = GLYPH_PACKS[style.glyphs]; }
      if (next !== c) {
        const gap = next >= 0 && c - next <= MAX_GAP ? textAs(mem, from + next, c - next, cur, glyphs) : '';
        out += gap || `\x1b[${b.top + r + 1};${b.left + c + 1}H`;
      }
      next = c + 1;
      const attr = attrOf(w);
      if (attr !== cur) {
        const bg = cur < 0 || (attr ^ cur) & 0xF0, fg = cur < 0 || ((attr ^ cur) & 0xF && !isBlank(w));   // a space shows no foreground
        if (bg) { out += fg ? sgr.full[attr] : sgr.bg[attr >> 4]; cur = fg ? attr : (cur & 0xF) | (attr & 0xF0); }
        else if (fg) { out += sgr.fg[attr & 0xF]; cur = attr; }
      }
      out += glyphs[w & 0xFF];
    }
  }
  if (out) out += sgr.full[DEFAULT_ATTR];
  return out;
}

module.exports = {
  TRAP_PRESENT, GLYPHS, GLYPH_PACKS, PALETTES, resolveStyle, FG_PALETTE, BG_PALETTE, FG_256, BG_256,
  sgrFor, detectColorMode, ansiSgr, canvasSgr, fillCanvasAnsi, createAnsiTranslator,
  readBlock, presentToVTerm, presentToAnsi, DrawnCells, DisplayError,
  assemblerExtension: { mnemonics: { present: { trapVec: TRAP_PRESENT, operandShape: '[sr]' } } },
};
