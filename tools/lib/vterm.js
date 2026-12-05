'use strict';
// Minimal virtual terminal: enough of VT100/ANSI to capture what an LCC+ game
// draws. Tracks a character grid, cursor, cursor visibility, and per-cell SGR
// color codes (so tests can assert on colors if they want to).

const COLOR_CHARS = 'krgybmcwKRGYBMCW';
const FG_CHAR_CACHE = new Map();
const BG_CHAR_CACHE = new Map();

function sgrToChar(a, bg) {
  if (!a) return '.';
  const cache = bg ? BG_CHAR_CACHE : FG_CHAR_CACHE;
  let ch = cache.get(a);
  if (ch !== undefined) return ch;
  const parts = a.split(';');
  let m = -1;
  for (let i = 0; i < parts.length; i++) {
    const x = Number(parts[i]);
    if (bg ? ((x >= 40 && x <= 47) || (x >= 100 && x <= 107)) : ((x >= 30 && x <= 37) || (x >= 90 && x <= 97))) {
      m = x;
      break;
    }
  }
  if (m === -1) ch = bg ? '.' : '*';
  else ch = COLOR_CHARS[bg ? (m >= 100 ? m - 100 + 8 : m - 40) : (m >= 90 ? m - 90 + 8 : m - 30)];
  cache.set(a, ch);
  return ch;
}

class VTerm {
  constructor(rows = 30, cols = 100) {
    this.rows = rows;
    this.cols = cols;
    this.bells = 0;
    this.cursorVisible = true;
    this.sgr = '';            // current SGR attribute string, e.g. "31;1"
    this.clearAll();
    this._esc = null;         // pending escape sequence buffer
    this.dirty = false;
  }

  clearAll() {
    this.grid = Array.from({ length: this.rows }, () => new Array(this.cols).fill(' '));
    this.attr = Array.from({ length: this.rows }, () => new Array(this.cols).fill(''));
    this.row = 0;
    this.col = 0;
    this.dirty = true;
  }

  home() { this.row = 0; this.col = 0; }

  _scroll() {
    this.grid.shift();
    this.attr.shift();
    this.grid.push(new Array(this.cols).fill(' '));
    this.attr.push(new Array(this.cols).fill(''));
    this.row = this.rows - 1;
  }

  _newline() {
    this.row++;
    if (this.row >= this.rows) this._scroll();
  }

  _put(ch) {
    if (this.col >= this.cols) {   // autowrap
      this.col = 0;
      this._newline();
    }
    this.grid[this.row][this.col] = ch;
    this.attr[this.row][this.col] = this.sgr;
    this.col++;
    this.dirty = true;
  }

  write(str) {
    for (const ch of str) this._char(ch);
  }

  _char(ch) {
    if (this._esc !== null) return this._escChar(ch);
    switch (ch) {
      case '\x1b': this._esc = ''; return;
      case '\n': this.col = 0; this._newline(); return;   // onlcr: \n => CR LF
      case '\r': this.col = 0; return;
      case '\b': if (this.col > 0) this.col--; return;
      case '\t': this.col = Math.min(this.cols - 1, (Math.floor(this.col / 8) + 1) * 8); return;
      case '\x07': this.bells++; return;
      default:
        if (ch < ' ') return;      // other control chars: ignore
        this._put(ch);
    }
  }

  _escChar(ch) {
    this._esc += ch;
    const s = this._esc;
    if (s === '[' || s === '(' || s === ')') return;
    if (s[0] !== '[') {          // two-char escapes (ESC c = reset, ESC 7/8 ...)
      if (s === 'c') this.clearAll();
      this._esc = null;
      return;
    }
    if (!/[@-~]/.test(ch) || s.length === 1) return; // CSI still collecting params
    this._esc = null;
    this._csi(s.slice(1, -1), ch);
  }

  _csi(params, final) {
    const priv = params.startsWith('?');
    const nums = (priv ? params.slice(1) : params).split(';').map(p => (p === '' ? NaN : parseInt(p, 10)));
    const n = (i, d) => (Number.isNaN(nums[i]) || nums[i] === undefined ? d : nums[i]);
    const clampR = r => Math.max(0, Math.min(this.rows - 1, r));
    const clampC = c => Math.max(0, Math.min(this.cols - 1, c));
    switch (final) {
      case 'H': case 'f': this.row = clampR(n(0, 1) - 1); this.col = clampC(n(1, 1) - 1); break;
      case 'A': this.row = clampR(this.row - n(0, 1)); break;
      case 'B': this.row = clampR(this.row + n(0, 1)); break;
      case 'C': this.col = clampC(this.col + n(0, 1)); break;
      case 'D': this.col = clampC(this.col - n(0, 1)); break;
      case 'G': this.col = clampC(n(0, 1) - 1); break;
      case 'J': {
        const mode = n(0, 0);
        if (mode === 2 || mode === 3) { const r = this.row, c = this.col; this.clearAll(); this.row = r; this.col = c; }
        else if (mode === 0) { this._eraseLine(this.row, this.col, this.cols); for (let r = this.row + 1; r < this.rows; r++) this._eraseLine(r, 0, this.cols); }
        else if (mode === 1) { for (let r = 0; r < this.row; r++) this._eraseLine(r, 0, this.cols); this._eraseLine(this.row, 0, this.col + 1); }
        break;
      }
      case 'K': {
        const mode = n(0, 0);
        if (mode === 0) this._eraseLine(this.row, this.col, this.cols);
        else if (mode === 1) this._eraseLine(this.row, 0, this.col + 1);
        else this._eraseLine(this.row, 0, this.cols);
        break;
      }
      case 'm': {
        const p = priv ? '' : params;
        this.sgr = (p === '' || p === '0') ? '' : p;
        break;
      }
      case 'h': case 'l':
        if (priv && n(0) === 25) this.cursorVisible = final === 'h';
        break;
      default: break; // ignore everything else
    }
  }

  _eraseLine(r, from, to) {
    for (let c = from; c < to; c++) { this.grid[r][c] = ' '; this.attr[r][c] = ''; }
    this.dirty = true;
  }

  // Plain text of the screen, trailing spaces / trailing blank rows trimmed.
  text() {
    const rows = this.rows;
    const grid = this.grid;
    const lines = new Array(rows);
    let last = -1;
    for (let r = 0; r < rows; r++) {
      const row = grid[r];
      let end = row.length;
      while (end > 0 && row[end - 1] === ' ') end--;
      if (end > 0) {
        lines[r] = end === row.length ? row.join('') : row.slice(0, end).join('');
        last = r;
      } else {
        lines[r] = '';
      }
    }
    if (last < 0) return '';
    lines.length = last + 1;
    return lines.join('\n');
  }

  // Color map: same shape as text; each cell is a letter for its SGR foreground
  // (or background when bg=true): k r g y b m c w, uppercase = bright, '.' default.
  colorText(bg = false) {
    const rows = this.rows;
    const cols = this.cols;
    const grid = this.grid;
    const attr = this.attr;
    const cache = bg ? BG_CHAR_CACHE : FG_CHAR_CACHE;
    const lines = new Array(rows);
    let last = -1;
    for (let r = 0; r < rows; r++) {
      const grow = grid[r];
      const arow = attr[r];
      let end = cols;
      while (end > 0 && grow[end - 1] === ' ' && !arow[end - 1]) end--;
      if (end === 0) {
        lines[r] = '';
        continue;
      }
      let s = '';
      for (let c = 0; c < end; c++) {
        const a = arow[c];
        if (!a) {
          s += grow[c] === ' ' ? ' ' : '.';
        } else {
          let ch = cache.get(a);
          if (ch === undefined) ch = sgrToChar(a, bg);
          s += ch;
        }
      }
      lines[r] = s;
      last = r;
    }
    if (last < 0) return '';
    lines.length = last + 1;
    return lines.join('\n');
  }
}

module.exports = VTerm;
