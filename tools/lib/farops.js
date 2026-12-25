'use strict';
// Instructions the build inserts; nobody writes them by hand. Both kinds are traps.
//
// 1. Far references. LCC's PC-relative forms reach only ±256 words (br*, ld, st,
// lea) or ±1024 (bl). When the build reports such a reference out of range, the
// line is rewritten into an equivalent far form (registers and flags preserved):
//
//   bl X          ->  farcall / .word X                 (trap 0xF1: lr = return, pc = X)
//   br X          ->  farjump / .word X                 (trap 0xF2: pc = X)
//   brz/bre X     ->  brnz s / farjump / .word X / s:   (inverted zero-flag test)
//   brnz/brne X   ->  brz s / farjump / .word X / s:
//   brCC X        ->  brCC t / br s / t: farjump / .word X / s:
//   lea rD, X     ->  ld rD, pool                       (shared literal pool, 0 extra code words)
//                     or fallback: ld rD, p / br s / p: .word X / s:
//   ld rD, X      ->  farld rD / .word X                (trap 0xF3: rD = mem[X])
//   st rS, X      ->  farst rS / .word X                (trap 0xF4: mem[X] = rS)
//
// These traps read the word after them as an absolute address.
//
// 2. Register lists. A run of pushes in the order r0 r1 r2 r3 r4 lr fp (any of them), or of pops in the
// opposite order, becomes one word (packStack):
//
//   push ... push  ->  pushm M                          (traps 0xC0-0xCF)
//   pop ... pop    ->  popm M                           (traps 0xD0-0xDF)
//   pop ... ret    ->  retm M                           (traps 0xE0-0xEF)
//
// M has bit i set for LIST[i]: bits 0-3 are the low bits of the trap vector, bits 4-6 its register field.

const TRAP_FARCALL = 0x00F1;
const TRAP_FARJUMP = 0x00F2;
const TRAP_FARLD = 0x00F3;
const TRAP_FARST = 0x00F4;
const PUSHM = 0xC0, POPM = 0xD0, RETM = 0xE0;
const LIST = [0, 1, 2, 3, 4, 7, 5];   // the registers of a list, in push order
const isStack = vec => vec >= PUSHM && vec < RETM + 16;
const isInserted = vec => (vec >= TRAP_FARCALL && vec <= TRAP_FARST) || isStack(vec);
const listOf = ir => LIST.filter((_, i) => ((ir & 0xF) | ((ir >>> 5) & 0x70)) >> i & 1);

const assemblerExtension = {
  mnemonics: {
    farcall: { trapVec: TRAP_FARCALL, operandShape: '(none)' },
    farjump: { trapVec: TRAP_FARJUMP, operandShape: '(none)' },
    farld: { trapVec: TRAP_FARLD, operandShape: '[dr]' },
    farst: { trapVec: TRAP_FARST, operandShape: '[sr]' },
  },
};
const list = vec => asm => ({ encoder: ([m]) => asm.assembleTrap([`r${m >> 4}`], vec | (m & 0xF)), operandShape: 'list' });
const stackExtension = { getMnemonics: asm => ({ pushm: list(PUSHM)(asm), popm: list(POPM)(asm), retm: list(RETM)(asm) }) };

// Runtime: call with the interpreter as `this` from executeTRAP.
function execInserted(it) {
  if (isStack(it.trapvec)) { if (stackOp(it.mem, it.r, it.ir)) it.pc = it.r[7]; return; }
  const target = it.mem[it.pc & 0xFFFF];
  if (it.trapvec === TRAP_FARLD || it.trapvec === TRAP_FARST) {
    if (it.trapvec === TRAP_FARLD) it.r[it.dr] = it.mem[target];
    else { it.mem[target] = it.r[it.sr]; if (target > it.memMax) it.memMax = target; }
    it.pc = (it.pc + 1) & 0xFFFF;
    return;
  }
  if (it.trapvec === TRAP_FARCALL) it.r[7] = (it.pc + 1) & 0xFFFF;
  it.pc = target & 0xFFFF;
}

// Run a pushm / popm / retm word on memory and registers. True for retm: the caller jumps to lr.
function stackOp(mem, r, ir) {
  const regs = listOf(ir), vec = ir & 0xF0;
  if (vec === PUSHM) for (const x of regs) { r[6] = (r[6] - 1) & 0xFFFF; mem[r[6]] = r[x]; }
  else for (let i = regs.length - 1; i >= 0; i--) { r[regs[i]] = mem[r[6]]; r[6] = (r[6] + 1) & 0xFFFF; }
  return vec === RETM;
}

const REG = { r0: 'r0', r1: 'r1', r2: 'r2', r3: 'r3', r4: 'r4', r5: 'r5', r6: 'r6', r7: 'r7', fp: 'r5', sp: 'r6', lr: 'r7' };
const BRANCHES = new Set(['br', 'bral', 'brz', 'bre', 'brnz', 'brne', 'brn', 'brp', 'brlt', 'brgt', 'brc', 'brb']);
const INVERT_BR = { brz: 'brnz', bre: 'brnz', brnz: 'brz', brne: 'brz' };
const LINE = /^\s*(?:([A-Za-z_$@][\w$@]*):)?\s*([A-Za-z]+)\s+([^;]*?)\s*(;.*)?$/;

// Parse a potentially far-relaxable instruction line.
function parseFarLine(line) {
  if (line === undefined) return null;
  const m = line.match(LINE);
  if (!m) return null;
  const [, label, mnemonicRaw, operandText] = m;
  const mn = mnemonicRaw.toLowerCase();
  const ops = operandText.split(',').map(s => s.trim()).filter(Boolean);
  return { label: label || '', mn, ops };
}

// Rewrite a far line. If `poolLabel` is provided (for lea), emits the compact
// pooled form without an inline branch-over-.word; `poolIsAddr` is true when
// re-relaxing a previously pooled `ld rD, __farlp_*` (still an address, not a load).
// Returns { lines, extraWords } or null if the line has no far form.
function relaxLine(line, id, poolLabel = null, poolIsAddr = false) {
  const parsed = parseFarLine(line);
  if (!parsed) return null;
  const { label, mn, ops } = parsed;
  const L = label ? `${label}:` : '';
  const ind = '        ';
  const p = `__far${id}_p`;
  const s = `__far${id}_s`;
  const t = `__far${id}_t`;

  if ((mn === 'bl' || mn === 'call' || mn === 'jsr') && ops.length === 1) {
    return { lines: [`${L}${ind}farcall`, `${ind}.word ${ops[0]}`], extraWords: 1 };
  }
  if (BRANCHES.has(mn) && ops.length === 1) {
    if (mn === 'br' || mn === 'bral') return { lines: [`${L}${ind}farjump`, `${ind}.word ${ops[0]}`], extraWords: 1 };
    const inv = INVERT_BR[mn];
    if (inv) {
      return { lines: [`${L}${ind}${inv} ${s}`, `${ind}farjump`, `${ind}.word ${ops[0]}`, `${s}:`], extraWords: 2 };
    }
    return { lines: [`${L}${ind}${mn} ${t}`, `${ind}br ${s}`, `${t}:${ind}farjump`, `${ind}.word ${ops[0]}`, `${s}:`], extraWords: 3 };
  }
  if ((mn === 'ld' || mn === 'st' || mn === 'lea') && ops.length === 2 && REG[ops[0].toLowerCase()]) {
    const [reg, target] = ops;
    if (mn === 'st' || (mn === 'ld' && !poolIsAddr)) return { lines: [`${L}${ind}far${mn} ${reg}`, `${ind}.word ${target}`], extraWords: 1 };
    if (poolLabel) return { lines: [`${L}${ind}ld ${reg}, ${poolLabel}`], extraWords: 0 };
    return { lines: [`${L}${ind}ld ${reg}, ${p}`, `${ind}br ${s}`, `${p}:${ind}.word ${target}`, `${s}:`], extraWords: 2 };
  }
  return null;
}

const SOURCE_LINE = /^\s*(?:([A-Za-z_$@][\w$@]*:))?\s*(?:([A-Za-z.]\S*)\s*([^;]*?))?\s*(?:;.*)?$/;   // label:, operation, operands

// Comment out the library routines (isLib(line)) nothing refers to, so a game pays only for the ones it uses. A routine is
// the code from a label after a ret / br / jmp / halt up to the next such label; it stays when a kept line names one of
// its labels. Data and the game's own code always stay (an error in new code must show before anything calls it).
function dropUnused(lines, isLib) {
  const parts = [], owner = new Map();
  let part = null, open = false;      // open: the next instruction can be reached from the one before it
  let labels = [], at = [];           // labels waiting for the line they name
  lines.forEach((line, i) => {
    const m = line.match(SOURCE_LINE);
    if (m && !m[1] && (!m[2] || m[2] === '.pool')) return;
    at.push(i);
    if (m && m[1]) labels.push(m[1].slice(0, -1));
    if (m && !m[2]) return;
    const mn = m ? m[2].toLowerCase() : '', code = !!m && !mn.startsWith('.');
    if (!part || part.code !== code || part.lib !== isLib(i) || (code && labels.length && !open)) parts.push(part = { code, lib: isLib(i), lines: [], names: [] });
    for (const name of labels) owner.set(name, part);
    part.lines.push(...at);
    part.names.push(...((m ? m[3] : line) || '').match(/[A-Za-z_$@][\w$@]*/g) || []);
    open = code && !['ret', 'br', 'jmp', 'halt'].includes(mn);
    labels = []; at = [];
  });
  const keep = new Set(parts.filter(x => !x.code || !x.lib));
  for (const x of keep) for (const name of x.names) if (owner.has(name)) keep.add(owner.get(name));
  for (const x of parts) if (!keep.has(x)) for (const i of x.lines) lines[i] = `;${lines[i]}`;
}

// Replace runs of push / pop lines (see the top) in place: the first line of a run becomes the list, the others
// comments. A label or anything but a comment ends a run, so jumps into the middle still work.
function packStack(lines, isBarrier) {
  const NAME = { 5: 'fp', 7: 'lr' };
  let run = null;                     // { mn, at, label, bits, last, rest: [line index] }
  const flush = ret => {
    if (run && run.rest.length + (ret === undefined ? 0 : 1) > 0) {
      const mn = ret === undefined ? `${run.mn}m` : 'retm', regs = LIST.filter((_, i) => run.bits >> i & 1).map(r => NAME[r] || `r${r}`);
      lines[run.at] = `${run.label}        ${mn} ${run.bits} ; ${regs.join(' ')}`;
      for (const i of ret === undefined ? run.rest : [...run.rest, ret]) lines[i] = `;${lines[i]}`;
    }
    run = null;
  };
  for (let i = 0; i < lines.length; i++) {
    if (isBarrier(i)) { flush(); continue; }
    const m = lines[i].match(SOURCE_LINE);
    if (m && !m[1] && !m[2]) continue;   // blank or comment
    const mn = m && m[2] ? m[2].toLowerCase() : '', arg = m && m[3] ? m[3] : '';
    if (mn === 'ret' && !arg && !m[1] && run && run.mn === 'pop') { flush(i); continue; }
    const at = mn === 'push' || mn === 'pop' ? LIST.findIndex(r => `r${r}` === REG[arg.toLowerCase()]) : -1;
    if (run && (m[1] || at < 0 || mn !== run.mn || (mn === 'push' ? at <= run.last : at >= run.last))) flush();
    if (at < 0) continue;
    if (run) { run.bits |= 1 << at; run.last = at; run.rest.push(i); } else run = { mn, at: i, label: m[1] || '', bits: 1 << at, last: at, rest: [] };
  }
  flush();
}

module.exports = { TRAP_FARCALL, TRAP_FARJUMP, TRAP_FARLD, TRAP_FARST, PUSHM, RETM, isStack, isInserted, listOf, stackOp, assemblerExtension, stackExtension, execInserted, parseFarLine, relaxLine, dropUnused, packStack };
