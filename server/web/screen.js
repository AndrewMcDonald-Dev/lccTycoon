'use strict';
// The terminal: a 100x31 grid fed with the ANSI output an SSH player would get, and drawing its cells on a
// canvas. Box, block and shade characters are drawn as shapes so walls and frames join at any size.
(root => {
  const ROWS = 31, COLS = 100;

  class Screen {
    constructor() {
      this.cells = Array.from({ length: ROWS * COLS }, () => ({ ch: ' ', fg: '#cad0dc', bg: '#11131a', bold: false }));
      this.dirty = new Set();
      this.row = 0; this.col = 0; this.saved = [0, 0];
      this.fg = '#cad0dc'; this.bg = '#11131a'; this.bold = false;
      this.canvasBg = '#11131a';       // the background of the last cleared screen
      this.rest = '';                  // an escape sequence cut off at the end of a message
      this.bells = 0;
    }

    put(ch) {
      if (this.row < ROWS && this.col < COLS) {
        const i = this.row * COLS + this.col, c = this.cells[i];
        if (c.ch !== ch || c.fg !== this.fg || c.bg !== this.bg || c.bold !== this.bold) { this.cells[i] = { ch, fg: this.fg, bg: this.bg, bold: this.bold }; this.dirty.add(i); }
      }
      if (this.col < COLS) this.col++;
    }

    write(s) {
      s = this.rest + s;
      this.rest = '';
      for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (ch === '\x1b') {
          const m = /^\x1b(?:\[([0-9;?]*)([@-~])|([78]))/.exec(s.slice(i, i + 64));
          if (!m) { if (s.length - i < 64) { this.rest = s.slice(i); return; } continue; }
          i += m[0].length - 1;
          if (m[3]) { if (m[3] === '7') this.saved = [this.row, this.col]; else [this.row, this.col] = this.saved; } else this.csi(m[1], m[2]);
        } else if (ch === '\r') this.col = 0;
        else if (ch === '\n') this.row = Math.min(ROWS - 1, this.row + 1);
        else if (ch === '\x07') this.bells++;
        else if (ch >= ' ') this.put(ch);
      }
    }

    csi(args, final) {
      const n = args.split(';').map(Number);
      if (final === 'H') { this.row = Math.max(0, (n[0] || 1) - 1); this.col = Math.max(0, (n[1] || 1) - 1); }
      else if (final === 'm') this.sgr(n);
      else if (final === 'J') { this.canvasBg = this.bg; const at = [this.row, this.col]; for (this.row = 0; this.row < ROWS; this.row++) { this.col = 0; while (this.col < COLS) this.put(' '); } [this.row, this.col] = at; }
    }

    sgr(n) {
      const rgb = i => `#${[n[i], n[i + 1], n[i + 2]].map(v => (v & 255).toString(16).padStart(2, '0')).join('')}`;
      for (let i = 0; i < n.length; i++) {
        if (n[i] === 0) this.bold = false;
        else if (n[i] === 1) this.bold = true;
        else if (n[i] === 38 && n[i + 1] === 2) { this.fg = rgb(i + 2); i += 4; }
        else if (n[i] === 48 && n[i + 1] === 2) { this.bg = rgb(i + 2); i += 4; }
      }
    }

    text() { return Array.from({ length: ROWS }, (_, r) => this.cells.slice(r * COLS, (r + 1) * COLS).map(c => c.ch).join('').trimEnd()).join('\n'); }
  }

  // Lines of a box character toward up, right, down, left: 0 none, 1 single, 2 double.
  const BOX = {};
  for (const [chars, arms] of [['│─┌┐└┘├┤┬┴┼', '1010 0101 0110 0011 1100 1001 1110 1011 0111 1101 1111'], ['║═╔╗╚╝╠╣╦╩╬', '2020 0202 0220 0022 2200 2002 2220 2022 0222 2202 2222'],
    ['╒╓╕╖╘╙╛╜╞╟╡╢╤╥╧╨╪╫', '0210 0120 0012 0021 1200 2100 1002 2001 1210 2120 1012 2021 0212 0121 1202 2101 1212 2121']]) {
    arms.split(' ').forEach((a, i) => { BOX[[...chars][i]] = [...a].map(Number); });
  }
  const BLOCK = { '█': [0, 0, 1, 1], '▀': [0, 0, 1, .5], '▄': [0, .5, 1, .5], '▌': [0, 0, .5, 1], '▐': [.5, 0, .5, 1], '■': [.2, .3, .6, .4] };
  const SHADE = { '░': .25, '▒': .5, '▓': .75 };

  function drawBox(ctx, arms, x, y, w, h) {
    const t = Math.max(1, Math.round(h / 14)), cx = Math.round(x + w / 2 - t / 2), cy = Math.round(y + h / 2 - t / 2), gap = Math.max(t, Math.round(h / 9));
    const [u, r, d, l] = arms, most = (a, b) => Math.max(a, b);
    const reachX = most(u, d) === 2 ? gap : 0, reachY = most(l, r) === 2 ? gap : 0;
    const vert = (n, y0, y1) => { if (n === 1) ctx.fillRect(cx, y0, t, y1 - y0); else if (n === 2) { ctx.fillRect(cx - gap, y0, t, y1 - y0); ctx.fillRect(cx + gap, y0, t, y1 - y0); } };
    const horiz = (n, x0, x1) => { if (n === 1) ctx.fillRect(x0, cy, x1 - x0, t); else if (n === 2) { ctx.fillRect(x0, cy - gap, x1 - x0, t); ctx.fillRect(x0, cy + gap, x1 - x0, t); } };
    vert(u, y, cy + reachY + t); vert(d, cy - reachY, y + h);
    horiz(l, x, cx + reachX + t); horiz(r, cx - reachX, x + w);
  }

  // Draw one cell into the rectangle x, y, w, h (whole device pixels). `clear`: paint its background too.
  function drawCell(ctx, cell, x, y, w, h, clear = true) {
    if (clear) { ctx.fillStyle = cell.bg; ctx.fillRect(x, y, w, h); }
    if (cell.ch === ' ') return;
    ctx.fillStyle = cell.fg;
    if (BOX[cell.ch]) { drawBox(ctx, BOX[cell.ch], x, y, w, h); return; }
    if (BLOCK[cell.ch]) { const [a, b, c, d] = BLOCK[cell.ch]; ctx.fillRect(x + Math.round(a * w), y + Math.round(b * h), Math.round(c * w), Math.round(d * h)); return; }
    if (SHADE[cell.ch]) { ctx.globalAlpha = SHADE[cell.ch]; ctx.fillRect(x, y, w, h); ctx.globalAlpha = 1; return; }
    ctx.font = `${cell.bold ? 'bold ' : ''}${Math.floor(h * .82)}px ui-monospace, "Cascadia Mono", "DejaVu Sans Mono", Menlo, Consolas, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(cell.ch, x + w / 2, y + h * .54, w * 1.25);
  }

  root.ScrapScreen = { Screen, drawCell, ROWS, COLS, BOX };
})(globalThis);
