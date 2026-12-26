#!/usr/bin/env node
'use strict';
// Harness self-test: the fast interpreter core must match upstream lccjs
// step() exactly (registers, flags, memory, screen, step count) on every
// bundled demo and every game. Run: node tools/selftest.js
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');
const { build, ROOT, VENDOR } = require('./lib/assemble');
const { runHeadless } = require('./lib/headless');
const { parseKeys } = require('./lib/keys');
const display = require('./lib/display');

// Interactive terminal display checks: built-in opaque palette, canvas fill, SGR translator.
(function testInteractiveDisplay() {
  const mem = new Uint16Array(64);
  // 3x1 block at (0,0): [attr=0 space, FG_GREEN 'A', FG_BLACK|BG_BYELLOW '@']
  mem[0] = 3; mem[1] = 1; mem[2] = 0; mem[3] = 0;
  mem[4] = 32;                     // attr=0 (must still get explicit opaque RGB bg, never bare \x1b[0m)
  mem[5] = 65 | 0x0200;            // FG_GREEN on BG_BLACK
  mem[6] = 64 | 0xB000;            // FG_BLACK on BG_BYELLOW
  const prev = new display.DrawnCells();
  const out = display.presentToAnsi(mem, 0, prev, { colorMode: 'truecolor' });
  assert(!out.includes('\x1b[0m'), 'presentToAnsi must not emit bare SGR reset (see-through default bg)');
  assert(out.includes('48;2;17;19;26m'), 'attr=0 and BG_BLACK must use explicit opaque canvas RGB');
  assert(out.includes('38;2;68;179;96mA'), 'FG_GREEN cell uses built-in RGB palette');
  assert(out.includes('38;2;17;19;26;48;2;245;204;66m@'), 'cursor cell uses dark ink on bright yellow RGB');
  assert.strictEqual(display.presentToAnsi(mem, 0, prev, { colorMode: 'truecolor' }), '', 'unchanged frame diffs to empty');

  // 256-color fallback uses fixed 16..255 indices (never terminal 0..15 theme colors).
  const out256 = display.presentToAnsi(mem, 0, new display.DrawnCells(), { colorMode: '256' });
  assert(out256.includes('48;5;233m'), '256-color mode uses fixed opaque background index 233');

  // Canvas fill covers every row with explicit opaque background and disables/restores autowrap.
  const canvas = display.fillCanvasAnsi(3, 5, 'truecolor');
  assert(canvas.includes('\x1b[?7l') && canvas.includes('\x1b[?7h'), 'canvas fill guards autowrap');
  assert(canvas.includes('\x1b[3;1H     '), 'canvas fill paints bottom row with spaces');

  // Stream translator handles split escape sequences (term_color/term_reset in lemonade) without see-through resets.
  const tr = display.createAnsiTranslator('truecolor');
  const translated = tr.translate('\x1b[') + tr.translate('33') + tr.translate('mHI') + tr.translate('\x1b[0m!');
  assert(!translated.includes('\x1b[0m'), 'SGR 0 reset translates to opaque default style');
  assert(translated.includes('38;2;217;168;62;48;2;17;19;26mHI'), 'SGR 33 translates to built-in yellow on opaque canvas');
  assert(translated.includes('38;2;202;208;220;48;2;17;19;26m!'), 'SGR 0 restores built-in white on opaque canvas');

  // Color mode detection.
  assert.strictEqual(display.detectColorMode({ TERM: 'xterm-256color' }), 'truecolor');
  assert.strictEqual(display.detectColorMode({ TERM_PROGRAM: 'Apple_Terminal' }), '256');
  assert.strictEqual(display.detectColorMode({ TERM_PROGRAM: 'Apple_Terminal', COLORTERM: 'truecolor' }), 'truecolor');
  assert.strictEqual(display.detectColorMode({ TERM: 'linux' }), 'ansi');
  assert.strictEqual(display.detectColorMode({ LCC_COLOR_MODE: 'ansi', COLORTERM: 'truecolor' }), 'ansi');
})();

// Glyph packs and palettes: one column per glyph, 7-bit ascii, no two map symbols alike, colors that stay apart.
(function testGlyphPacksAndPalettes() {
  const { GLYPH_PACKS, PALETTES } = display;
  for (const [name, g] of Object.entries(GLYPH_PACKS)) {
    assert.strictEqual(g.length, 256, `${name}: 256 glyphs`);
    for (const [i, ch] of g.entries()) {
      assert(/^[^\p{M}\p{C}\p{Emoji_Presentation}]$/u.test(ch) && ch.codePointAt(0) < 0x2E80, `${name} glyph ${i} is one printable column`);
      if (i >= 32 && i < 127) assert.strictEqual(ch, String.fromCharCode(i), `${name}: prose is unchanged`);
    }
  }
  assert(GLYPH_PACKS.ascii.every(ch => ch >= ' ' && ch <= '~'), 'ascii is 7-bit');
  // SCRAPCORE's map symbols (games/scrap/src/defs.ap GL_*) and robots stay distinct in every pack.
  const defs = fs.readFileSync(path.join(ROOT, 'games/scrap/src/defs.ap'), 'utf8');
  const codes = [...defs.matchAll(/\.define GL_\w+\s+(?:'(.)'|(\d+))/g)].map(m => (m[1] ? m[1].charCodeAt(0) : +m[2]));
  assert(codes.length > 20, 'found the GL_ defines');
  const all = [...codes, ...'fsrWBktlxKH'].map(c => (typeof c === 'number' ? c : c.charCodeAt(0)));
  for (const [name, g] of Object.entries(GLYPH_PACKS)) assert.strictEqual(new Set(all.map(c => g[c])).size, new Set(all).size, `${name}: map symbols are distinct`);

  // A style picks the pack and the palette; unknown names fall back to the defaults.
  const mem = new Uint16Array([2, 1, 0, 0, 0xC9 | 0x0200, 247 | 0x0E00]);   // green double corner, bright-cyan coolant
  const draw = style => display.presentToAnsi(mem, 0, new display.DrawnCells(), style);
  assert(draw({}).includes('╔') && draw({}).includes('≈'));
  assert(/#.*}/.test(draw({ glyphs: 'ascii' })) && !/[^\x00-\x7f]/.test(draw({ glyphs: 'ascii' })));
  assert(draw({ glyphs: 'unicode' }).includes('≋'));
  assert.strictEqual(draw({ glyphs: 'toString', palette: '__proto__' }), draw({}));
  assert(draw({ palette: 'high-contrast' }).includes('48;2;0;0;0m'));
  assert(draw({ palette: 'high-contrast', colorMode: 'ansi' }).includes(';92;40m'), 'a 16-color terminal gets the bright green');
  assert.strictEqual(display.createAnsiTranslator({ glyphs: 'ascii' }).translate('╔·x'), '#.x');

  // WCAG contrast, and CIE76 distance after simulating dichromacy (Machado et al. 2009, severity 1).
  const lin = v => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
  const lum = c => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
  const contrast = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
  const views = {
    deuteranopia: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.011820, 0.042940, 0.968881]],
    protanopia: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  };
  const lab = (rgb, view) => {
    const [r, g, b] = views[view].map(k => { const l = rgb.map(lin); return Math.max(0, Math.min(1, k[0] * l[0] + k[1] * l[1] + k[2] * l[2])); });
    const f = t => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
    const [x, y, z] = [f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047), f(0.2126 * r + 0.7152 * g + 0.0722 * b), f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883)];
    return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
  };
  const hc = PALETTES['high-contrast'], cb = PALETTES.colorblind;
  for (let i = 1; i < 16; i++) assert(contrast(hc.fg[i], hc.bg[0]) >= 7, `high-contrast color ${i} is at least 7:1 on the canvas`);
  for (const i of [1, 2, 3, 4, 5, 6, 8]) assert(contrast(hc.fg[15], hc.bg[i]) >= 7 && contrast(cb.fg[15], cb.bg[i]) >= 4.5, `white reads on background ${i}`);
  for (const i of [7, 9, 10, 11, 12, 13, 14, 15]) assert(contrast(hc.fg[0], hc.bg[i]) >= 7 && contrast(cb.fg[0], cb.bg[i]) >= 4.5, `black reads on background ${i}`);
  assert(contrast(PALETTES.default.fg[15], PALETTES.default.bg[3]) >= 7, 'row 31 (white on brown) reads in the default palette');
  // bars / messages, part tiers, hazard tiles; then highlight backgrounds
  for (const [layer, sets] of [['fg', [[7, 9, 10, 11], [7, 13, 14], [1, 6, 7, 11, 13, 14]]], ['bg', [[1, 2, 4, 5, 8], [7, 9, 11, 14]]]]) {
    for (const set of sets) for (const a of set) for (const b of set) for (const view of Object.keys(views)) {
      if (a < b) assert(Math.hypot(...lab(cb[layer][a], view).map((v, i) => v - lab(cb[layer][b], view)[i])) >= 22, `colorblind ${layer} ${a} and ${b} stay apart in ${view}`);
    }
  }
})();

// Far-reference relaxation must stop and report genuine errors (fixtures in tools/tests/build_errors).
(function testRelaxationErrors() {
  const dir = path.join(ROOT, 'tools', 'tests', 'build_errors');
  const fail = f => {
    try { build(path.join(dir, f), {}); } catch (e) { return { diags: e.diagnostics || [] }; }
    assert.fail(`${f} should not build`);
  };
  // straddle.ap used to loop forever: build it in a child process with a timeout.
  const cp = require('child_process').spawnSync(process.execPath,
    [path.join(ROOT, 'tools', 'lccgame.js'), 'build', path.join(dir, 'straddle.ap'), '--out', path.join(require('os').tmpdir(), 'lcc-straddle.ep')],
    { encoding: 'utf8', timeout: 20000 });
  assert(!cp.error, `straddle.ap build must terminate (${cp.error && cp.error.code})`);
  assert(cp.status !== 0 && /straddle\.ap:7: error: Program too big\n\s+brlt main\n/.test(cp.stderr),
    `straddle.ap reports Program too big on the author's line, got:\n${cp.stderr}`);
  const bl = fail('bad_label.ap');
  assert.deepStrictEqual(bl.diags.map(d => [d.line, d.message]), [[5, 'Invalid operation'], [6, 'Bad label']], 'bad_label.ap keeps both errors');
  const ty = fail('typo.ap');
  assert.deepStrictEqual(ty.diags.map(d => [d.line, d.message, d.source.trim()]), [[6, 'Undefined label', 'ld r0, no_such_var']], 'typo.ap reports its own source line');
  console.log('ok   far relaxation stops and reports genuine errors');
})();

// Literal-pool and veneer anchor safety: label-only `halt:` and computed `jmp`
// dispatch tables (including conditional `brz`/`jmp`/`.space` entries) must never
// be split by an inserted literal pool or veneer.
(function testPoolAnchorSafety() {
  const os = require('os');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lcc-anchor-'));
  const runSrc = src => {
    const f = path.join(tmp, 't.ap');
    fs.writeFileSync(f, src);
    return runHeadless(build(f), { maxSteps: 2000 });
  };
  try {
    // 1. Label-only `halt:` is fall-through code, not a terminator.
    const r1 = runSrc(`
        .lccplus
        .start main
main:
        lea r1, far_data
halt:
        mov r0, 42
        halt
pad:    .zero 300
far_data: .word 99
`);
    assert.strictEqual(r1.status, 'halted');
    assert.strictEqual(r1.registers[0], 42, 'label-only halt: must not accept a pool');

    // 2. Computed dispatch table with unlabeled `ret` followed by `e1: brz good`.
    const r2 = runSrc(`
        .lccplus
        .start main
main:
        lea r1, far_data
        mov r0, 0
        cmp r0, 0
        lea r2, table
        jmp r2, 1
table:
        ret
e1:     brz good
        mov r0, 7
        halt
good:
        mov r0, 42
        halt
pad:    .zero 300
far_data: .word 99
`);
    assert.strictEqual(r2.status, 'halted');
    assert.strictEqual(r2.registers[0], 42, 'computed jmp table with brz entry must not be split by pool');

    // 3. Same table with 3 far `bl` calls (veneer candidate).
    const r3 = runSrc(`
        .lccplus
        .start main
main:
        bl far_fn
        bl far_fn
        bl far_fn
        mov r0, 0
        cmp r0, 0
        lea r2, table
        jmp r2, 1
table:
        ret
e1:     brz good
        mov r0, 7
        halt
good:
        mov r0, 42
        halt
pad:    .zero 1100
far_fn:
        ret
`);
    assert.strictEqual(r3.status, 'halted');
    assert.strictEqual(r3.registers[0], 42, 'computed jmp table must not be split by veneer');

    // 4. Column-zero `halt` (no colon) is a label, not an instruction.
    const r4 = runSrc(`
        .lccplus
        .start main
main:
        lea r1, far_data
halt
        mov r0, 42
        halt
pad:    .zero 300
far_data: .word 99
`);
    assert.strictEqual(r4.status, 'halted');
    assert.strictEqual(r4.registers[0], 42, 'column-0 bare `halt` label must not accept a pool');

    // 5. Computed dispatch table where entry 1 is an ordinary instruction (`e1: mov r0, 42`).
    const r5 = runSrc(`
        .lccplus
        .start main
main:
        lea r1, far_data
        lea r2, table
        jmp r2, 1
table:
        ret
e1:     mov r0, 42
        halt
pad:    .zero 300
far_data: .word 99
`);
    assert.strictEqual(r5.status, 'halted');
    assert.strictEqual(r5.registers[0], 42, 'computed jmp table before ordinary instruction must not be split by pool');

    // 6. Same computed dispatch table with 3 far `bl` calls (veneer candidate).
    const r6 = runSrc(`
        .lccplus
        .start main
main:
        bl far_fn
        bl far_fn
        bl far_fn
        lea r2, table
        jmp r2, 1
table:
        ret
e1:     mov r0, 42
        halt
pad:    .zero 1100
far_fn:
        ret
`);
    assert.strictEqual(r6.status, 'halted');
    assert.strictEqual(r6.registers[0], 42, 'computed jmp table before ordinary instruction must not be split by veneer');

    // 7. `br table+1`, `jsrr r2, 1`, `.word table+1` + `ld/jmp`, `ret 1`, `jmp lr, 0` (no .pool -> never split).
    const r7 = runSrc(`
        .lccplus
        .start main
main:
        lea r1, far_data
        br table+1
table:
        ret
e1      mov r0, 42
        halt
pad:    .zero 300
far_data: .word 99
`);
    assert.strictEqual(r7.status, 'halted');
    assert.strictEqual(r7.registers[0], 42, 'br table+1 must not be split when no .pool is declared');

    const r8 = runSrc(`
        .lccplus
        .start main
main:
        bl far_fn
        bl far_fn
        bl far_fn
        lea r2, table
        jsrr r2, 1
        halt
table:
        ret
e1:     mov r0, 42
        ret
pad:    .zero 1100
far_fn:
        ret
`);
    assert.strictEqual(r8.status, 'halted');
    assert.strictEqual(r8.registers[0], 42, 'jsrr r2, 1 must not be split by veneer');

    const r9 = runSrc(`
        .lccplus
        .start main
main:
        lea r1, far_data
        ld r2, ptr
        jmp r2, 0
ptr:    .word table+1
table:
        ret
e1:     mov r0, 42
        halt
pad:    .zero 300
far_data: .word 99
`);
    assert.strictEqual(r9.status, 'halted');
    assert.strictEqual(r9.registers[0], 42, 'ld ptr (.word table+1) + jmp must not be split');

    const r10 = runSrc(`
        .lccplus
        .start main
main:
        lea r1, far_data
        lea lr, table
        ret 1
table:
        ret
e1:     mov r0, 42
        halt
pad:    .zero 300
far_data: .word 99
`);
    assert.strictEqual(r10.status, 'halted');
    assert.strictEqual(r10.registers[0], 42, 'ret 1 must not be split');

    // 8. Explicit `.pool` places shared literal pools and branch veneers cleanly.
    const fPool = path.join(tmp, 'pool.ap');
    fs.writeFileSync(fPool, `
        .lccplus
        .start main
main:
        lea r1, far_data
        lea r2, far_data
        bl far_fn
        bl far_fn
        bl far_fn
        ldr r0, r1, 0
        halt
        .pool
pad:    .zero 1100
far_fn:
        ret
far_data: .word 42
`);
    const bPool = build(fPool);
    assert(Object.keys(bPool.symbols).some(k => k.startsWith('__farlp_')), '.pool allocates shared literal pool');
    assert(Object.keys(bPool.symbols).some(k => k.startsWith('__farvn_')), '.pool allocates shared branch veneer');
    const rPool = runHeadless(bPool, { maxSteps: 2000 });
    assert.strictEqual(rPool.status, 'halted');
    assert.strictEqual(rPool.registers[0], 42, 'explicit .pool program runs identically');
    console.log('ok   literal pools and veneers honor explicit .pool and never split arbitrary code');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})();

// run --show changed --colors must include frames whose only change is a color (fg or bg).
(function testColorOnlyChange() {
  const run = (...a) => {
    const r = require('child_process').spawnSync(process.execPath, [path.join(ROOT, 'tools', 'lccgame.js'), 'run',
      path.join(ROOT, 'tools', 'tests', 'color_only.ap'), '--frames', '5', '--show', 'changed', ...a], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, `color_only.ap run failed:\n${r.stderr}`);
    return (r.stdout.match(/^=== frame \d+/gm) || []).map(l => +l.split(' ')[2]);
  };
  assert.deepStrictEqual(run('--colors'), [0, 1, 2, 3], 'changed + --colors lists fg-only, bg-only and text-only frames');
  assert.deepStrictEqual(run(), [0, 3], 'plain changed still lists text changes only');
  console.log('ok   run --show changed --colors includes color-only frames');
})();

// Self-modifying code inside a hot JIT loop must invalidate compiled blocks and match upstream.
(function testSelfModifyingJit() {
  const tmp = path.join(require('os').tmpdir(), 'lcc-smc-selftest.ap');
  fs.writeFileSync(tmp, [
    '        .lccplus',
    '        mov r0, 0',
    '        mov r1, 30',
    'loop:   add r0, r0, 1',
    '        cmp r1, 10',
    '        brnz next',
    '        ld r2, patched',
    '        st r2, loop',
    'next:   sub r1, r1, 1',
    '        brp loop',
    '        st r0, result',
    '        halt',
    'patched: add r0, r0, 2',
    'result: .word 0',
  ].join('\n'));
  try {
    const b = build(tmp);
    const fast = runHeadless(b, { batches: [], rows: 24, cols: 80 });
    const slow = runHeadless(b, { batches: [], rows: 24, cols: 80, slow: true });
    assert.strictEqual(fast.status, slow.status, 'SMC status matches upstream');
    assert.strictEqual(fast.steps, slow.steps, 'SMC steps match upstream');
    assert.strictEqual(fast.mem[b.symbols.result], slow.mem[b.symbols.result], 'SMC result matches upstream');
    assert.strictEqual(fast.mem[b.symbols.result], 39, 'SMC loop switched from +1 to +2 after 21st iteration');
    console.log('ok   fastcore JIT invalidates self-modifying code accurately');
  } finally {
    try { fs.unlinkSync(tmp); } catch (_) {}
  }
})();

// The instructions the build inserts (register lists, far loads and stores) do what the source says, hot or cold.
(function testInsertedInstructions() {
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'lcc-inserted-'));
  const tmp = path.join(dir, 'inserted.ap');
  fs.writeFileSync(tmp, [
    '        .lccplus',
    '        .start main',
    '        .include "util.ap"',
    'main:   mov r0, 1',
    '        mov r1, 2',
    '        mov r2, 3',
    '        mov r3, 4',
    '        lea r4, 0x4E20',          // a constant no mov can hold
    'loop:   bl sub1',
    '        ld r0, count',            // far
    '        add r0, r0, 1',
    '        st r0, count',
    '        mov r1, 150',
    '        cmp r0, r1',
    '        brnz skip',
    '        ld r0, patch',            // far store into compiled code: sub1 adds 2 from now on
    '        st r0, step',
    'skip:   mov r0, 1',
    '        mov r1, 2',
    '        sub r4, r4, 1',
    '        ld r3, last',
    '        cmp r4, r3',
    '        mov r3, 4',
    '        brnz loop',
    '        st r2, kept',
    '        mov r0, 9',
    '        mov r1, 7',
    '        bl util_min',
    '        st r0, least',
    '        halt',
    'last:   .word 0x4E20-300',
    'sub1:   push r0', '        push r2', '        push r4', '        push lr',
    '        mov r0, 0', '        mov r4, 0', '        mov lr, 0',
    '        ld r2, total',
    'step:   add r2, r2, 1',
    '        st r2, total',
    '        pop lr', '        pop r4', '        pop r2', '        pop r0',
    '        ret',
    '        push r1', '        push r0',   // not in list order: stays two pushes
    '        .zero 600',
    'count:  .word 0', 'total:  .word 0', 'kept:   .word 0', 'least:  .word 0',
    'patch:  add r2, r2, 2',
  ].join('\n'));
  try {
    const b = build(tmp), at = l => b.symbols[l], text = b.listing.map(l => l.text).join('\n');
    for (const mn of ['pushm 53', 'retm 53', 'farld r0', 'farst r0']) assert(text.includes(mn), `the build inserts ${mn}`);
    assert(at('util_min') !== undefined && at('util_max') === undefined, 'only the library routines in use are assembled');
    const fast = runHeadless(b, { batches: [], rows: 24, cols: 80 }), slow = runHeadless(b, { batches: [], rows: 24, cols: 80, slow: true });
    for (const r of [fast, slow]) {
      assert.strictEqual(r.status, 'halted');
      assert.deepStrictEqual(['count', 'total', 'kept', 'least'].map(l => r.mem[at(l)]), [300, 150 + 300, 3, 7]);
    }
    assert.strictEqual(fast.steps, slow.steps);
    assert.deepStrictEqual(Array.from(fast.mem), Array.from(slow.mem));
    console.log('ok   inserted register lists, far loads and stores, pooled constants and library pruning');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
})();

// Frames drawn as changes on top of each other look like the same frames drawn whole, in every color mode.
(function testPresentDiffs() {
  const ROWS = 6, COLS = 20;
  const apply = (screen, out) => {
    let row = 0, col = 0;
    for (const m of out.matchAll(/\x1b\[(\d+);(\d+)H|\x1b\[([\d;]*)m|([^\x1b])/gu)) {
      if (m[1]) { row = m[1] - 1; col = m[2] - 1; }
      else if (m[3] !== undefined) {
        const p = m[3].split(';').map(Number);
        for (let i = 0; i < p.length; i++) {
          if (p[i] === 38 || p[i] === 48) { const n = p[i + 1] === 2 ? 5 : 3; screen[p[i] === 38 ? 'fg' : 'bg'] = p.slice(i, i + n).join(';'); i += n - 1; }
          else if (p[i] >= 40 && p[i] < 50 || p[i] >= 100) screen.bg = p[i];
          else if (p[i] >= 30) screen.fg = p[i];
          else if (p[i] === 0) { screen.fg = 'default'; screen.bg = 'default'; }
          else assert.fail(`unexpected SGR ${m[3]}`);
        }
      } else screen.cells[row * COLS + col++] = m[4] === ' ' ? ` ${screen.bg}` : `${m[4]} ${screen.fg} ${screen.bg}`;
    }
    return screen.cells;
  };
  let seed = 7;
  const rnd = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff, (seed >> 8) % n);
  for (const colorMode of ['truecolor', '256', 'ansi']) {
    const mem = new Uint16Array(4 + ROWS * COLS).fill(32);
    mem.set([COLS, ROWS, 0, 0]);
    const drawn = new display.DrawnCells(), screen = { cells: [] };
    for (let frame = 0; frame < 300; frame++) {
      for (let k = rnd(12); k > 0; k--) mem[4 + rnd(ROWS * COLS)] = (rnd(3) ? 65 + rnd(4) : 32) | rnd(4) << 8 | rnd(3) << 12;
      const cells = apply(screen, display.presentToAnsi(mem, 0, drawn, { colorMode }));
      assert.deepStrictEqual(cells, apply({ cells: [] }, display.presentToAnsi(mem, 0, new display.DrawnCells(), { colorMode })), `${colorMode} frame ${frame}`);
    }
  }
  console.log('ok   frame changes add up to the whole frame in every color mode');
})();

const files = [];
const demoDir = path.join(VENDOR, 'plusdemos');
for (const f of fs.readdirSync(demoDir).sort()) if (f.endsWith('.ap')) files.push(path.join(demoDir, f));
for (const base of ['games', 'lib/tests']) {
  const walk = d => { if (!fs.existsSync(d)) return; for (const e of fs.readdirSync(d).sort()) { const p = path.join(d, e); if (fs.statSync(p).isDirectory()) walk(p); else if (e === 'main.ap' || (base === 'lib/tests' && e.endsWith('.ap'))) files.push(p); } };
  walk(path.join(ROOT, base));
}
const keys = parseKeys('_ 1 d 5 w 9 s 3 a <enter> g b _3 q _2 q');
const digest = r => crypto.createHash('sha1').update(Buffer.from(r.mem.buffer)).digest('hex').slice(0, 12);
let bad = 0;
for (const f of files) {
  let b;
  try { b = build(f); } catch (e) { console.log(`skip ${path.relative(ROOT, f)} (does not build)`); continue; }
  const opts = { batches: keys, rows: 30, cols: 100, maxSteps: 30_000_000 };
  const fast = runHeadless(b, opts);
  const slow = runHeadless(b, { ...opts, slow: true });
  const same = fast.status === slow.status && fast.steps === slow.steps && fast.screen === slow.screen
    && digest(fast) === digest(slow) && fast.registers.join() === slow.registers.join();
  console.log(`${same ? 'ok  ' : 'DIFF'} ${path.relative(ROOT, f)} (${fast.status}, ${fast.steps} steps)`);
  if (!same) { bad++; console.log(`     fast: ${fast.status} ${fast.steps} ${digest(fast)} | slow: ${slow.status} ${slow.steps} ${digest(slow)}`); }
}
console.log(bad ? `${bad} mismatches` : 'fast core matches upstream on all programs');
process.exit(bad ? 1 : 0);
