'use strict';
// Far references. LCC's PC-relative forms reach only ±256 words (br*, ld, st,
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
//   ld rD, X      ->  ld rD, pool / ldr rD, rD, 0       (shared literal pool, +1 code word)
//                     or fallback: ld rD, p / br s / p: .word X / s: ldr rD, rD, 0
//   st rS, X      ->  push rT / ld rT, pool / str rS, rT, 0 / pop rT
//                     or fallback: push rT / ld rT, p / br s / p: .word X / s: str rS, rT, 0 / pop rT
//
// farcall/farjump read the word after the trap as an absolute address.

const TRAP_FARCALL = 0x00F1;
const TRAP_FARJUMP = 0x00F2;

const assemblerExtension = {
  mnemonics: {
    farcall: { trapVec: TRAP_FARCALL, operandShape: '(none)' },
    farjump: { trapVec: TRAP_FARJUMP, operandShape: '(none)' },
  },
};

// Runtime: call with the interpreter as `this` from executeTRAP.
function execFarTrap(it) {
  const target = it.mem[it.pc & 0xFFFF];
  if (it.trapvec === TRAP_FARCALL) it.r[7] = (it.pc + 1) & 0xFFFF;
  it.pc = target & 0xFFFF;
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

// Rewrite a far line. If `poolLabel` is provided (for ld/lea/st), emits the
// compact pooled form without an inline branch-over-.word; if `poolIsAddr` is
// true (re-relaxing a previously pooled `ld rD, __farlp_*`), omits the extra ldr.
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
  if ((mn === 'ld' || mn === 'lea') && ops.length === 2 && REG[ops[0].toLowerCase()]) {
    const rd = ops[0];
    const target = ops[1];
    const needDeref = mn === 'ld' && !poolIsAddr;
    if (poolLabel) {
      if (needDeref) {
        return { lines: [`${L}${ind}ld ${rd}, ${poolLabel}`, `${ind}ldr ${rd}, ${rd}, 0`], extraWords: 1 };
      }
      return { lines: [`${L}${ind}ld ${rd}, ${poolLabel}`], extraWords: 0 };
    }
    const tail = needDeref ? [`${s}:${ind}ldr ${rd}, ${rd}, 0`] : [`${s}:`];
    return { lines: [`${L}${ind}ld ${rd}, ${p}`, `${ind}br ${s}`, `${p}:${ind}.word ${target}`, ...tail], extraWords: needDeref ? 3 : 2 };
  }
  if (mn === 'st' && ops.length === 2 && REG[ops[0].toLowerCase()]) {
    const rs = ops[0];
    const tmp = REG[rs.toLowerCase()] === 'r0' ? 'r1' : 'r0';
    if (poolLabel) {
      return {
        lines: [`${L}${ind}push ${tmp}`, `${ind}ld ${tmp}, ${poolLabel}`, `${ind}str ${rs}, ${tmp}, 0`, `${ind}pop ${tmp}`],
        extraWords: 3,
      };
    }
    return {
      lines: [`${L}${ind}push ${tmp}`, `${ind}ld ${tmp}, ${p}`, `${ind}br ${s}`, `${p}:${ind}.word ${ops[1]}`, `${s}:${ind}str ${rs}, ${tmp}, 0`, `${ind}pop ${tmp}`],
      extraWords: 5,
    };
  }
  return null;
}

module.exports = { TRAP_FARCALL, TRAP_FARJUMP, assemblerExtension, execFarTrap, parseFarLine, relaxLine };
