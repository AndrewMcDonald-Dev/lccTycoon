'use strict';
// Fast execution core for the LCC+ harness (headless runner, interactive player,
// and SSH versus server). Semantics match upstream vendor/lccjs Interpreter#step()
// bit-for-bit (verified by tools/selftest.js against upstream step()).
//
// Provides:
//   fastStep()               — allocation-free single-instruction step
//   fastRun(it, limit, hot)  — tight batch loop with hot superblock JIT
//                              (fall-through across conditional branches,
//                              self-loop compilation, dead-flag elimination,
//                              cross-run code-keyed function cache, and exact
//                              store-invalidation for self-modifying code)

const { TRAP_FARCALL, TRAP_FARJUMP, TRAP_FARLD, TRAP_FARST, PUSHM, RETM, isStack, listOf, stackOp } = require('./farops');

const MAX_MEMORY = 65536;
const JIT_THRESHOLD = 48;
const JIT_MAX_BLOCK = 64;
const FN_CACHE_MAX = 8192;
const EOP_RAND = 0x1F;

// Shared cache of compiled superblock functions keyed by (startPc + exact machine words).
// Compiled functions close over no VM instance state, so identical code across test
// scenarios or multiplayer racers reuses already-TurboFan-optimized JS functions.
const fnCache = new Map();

// ---- Single-step fast path (compatibility API) -----------------------------

function fastStep() {
  const mem = this.mem;
  const r = this.r;
  const ir = mem[this.pc];
  this.pc = (this.pc + 1) & 0xFFFF;
  this.ir = ir;

  switch (ir >>> 12) {
    case 0: { // BR
      const code = (ir >>> 9) & 7;
      if (
        code === 7 ||
        (code === 0 ? this.z === 1 :
         code === 1 ? this.z === 0 :
         code === 2 ? this.n === 1 :
         code === 3 ? this.n === this.z :
         code === 4 ? this.n !== this.v :
         code === 5 ? (this.n === this.v && this.z === 0) :
         this.c === 1)
      ) {
        this.pc = (this.pc + ((ir << 23) >> 23)) & 0xFFFF;
      }
      break;
    }
    case 1: { // ADD
      const dr = (ir >>> 9) & 7;
      const x = r[(ir >>> 6) & 7];
      const y = (ir & 0x20) ? (((ir << 27) >> 27) & 0xFFFF) : r[ir & 7];
      const sum = x + y;
      const res = sum & 0xFFFF;
      this.n = (res >>> 15) & 1;
      this.z = res === 0 ? 1 : 0;
      this.c = (sum >>> 16) & 1;
      this.v = ((~(x ^ y) & (x ^ res)) >>> 15) & 1;
      r[dr] = res;
      break;
    }
    case 2: // LD
      r[(ir >>> 9) & 7] = mem[(this.pc + ((ir << 23) >> 23)) & 0xFFFF];
      break;
    case 3: { // ST
      const addr = (this.pc + ((ir << 23) >> 23)) & 0xFFFF;
      mem[addr] = r[(ir >>> 9) & 7];
      if (addr > this.memMax) this.memMax = addr;
      break;
    }
    case 4: // BL / BLR
      r[7] = this.pc;
      this.pc = (ir & 0x800)
        ? ((this.pc + ((ir << 21) >> 21)) & 0xFFFF)
        : ((r[(ir >>> 6) & 7] + ((ir << 26) >> 26)) & 0xFFFF);
      break;
    case 5: { // AND
      const dr = (ir >>> 9) & 7;
      const x = r[(ir >>> 6) & 7];
      const res = ((ir & 0x20) ? (x & ((ir << 27) >> 27)) : (x & r[ir & 7])) & 0xFFFF;
      r[dr] = res;
      this.n = (res >>> 15) & 1;
      this.z = res === 0 ? 1 : 0;
      break;
    }
    case 6: // LDR
      r[(ir >>> 9) & 7] = mem[(r[(ir >>> 6) & 7] + ((ir << 26) >> 26)) & 0xFFFF];
      break;
    case 7: // STR
      mem[(r[(ir >>> 6) & 7] + ((ir << 26) >> 26)) & 0xFFFF] = r[(ir >>> 9) & 7];
      break;
    case 8: { // CMP
      const x = r[(ir >>> 6) & 7];
      const y = (ir & 0x20) ? (((ir << 27) >> 27) & 0xFFFF) : r[ir & 7];
      const uy = (-y) & 0xFFFF;
      const sum = x + uy;
      const res = sum & 0xFFFF;
      this.n = (res >>> 15) & 1;
      this.z = res === 0 ? 1 : 0;
      this.c = (sum >>> 16) & 1;
      this.v = ((~(x ^ uy) & (x ^ res)) >>> 15) & 1;
      break;
    }
    case 9: { // NOT
      const res = (~r[(ir >>> 6) & 7]) & 0xFFFF;
      r[(ir >>> 9) & 7] = res;
      this.n = (res >>> 15) & 1;
      this.z = res === 0 ? 1 : 0;
      break;
    }
    case 10: { // Extended
      const eop = ir & 0x1F;
      const reg9 = (ir >>> 9) & 7;
      if (eop === 0) {
        const sp = (r[6] - 1) & 0xFFFF; r[6] = sp; mem[sp] = r[reg9];
      } else if (eop === 1) {
        r[reg9] = mem[r[6]]; r[6] = (r[6] + 1) & 0xFFFF;
      } else if (eop === 12) {
        r[reg9] = r[(ir >>> 6) & 7];
      } else if (eop === 4) {
        const ct = (ir >>> 5) & 0xF, val = r[reg9];
        this.c = (val >> (16 - ct)) & 1;
        const res = (val << ct) & 0xFFFF;
        r[reg9] = res; this.n = (res >>> 15) & 1; this.z = res === 0 ? 1 : 0;
      } else if (eop === 2) {
        const ct = (ir >>> 5) & 0xF, val = r[reg9];
        this.c = (val >> (ct - 1)) & 1;
        const res = val >>> ct;
        r[reg9] = res; this.n = (res >>> 15) & 1; this.z = res === 0 ? 1 : 0;
      } else if (eop === 3) {
        const ct = (ir >>> 5) & 0xF, val = r[reg9];
        this.c = (val >> (ct - 1)) & 1;
        const res = ((val >> ct) | ((val & 0x8000) ? (0xFFFF << (16 - ct)) : 0)) & 0xFFFF;
        r[reg9] = res; this.n = (res >>> 15) & 1; this.z = res === 0 ? 1 : 0;
      } else if (eop === 10) {
        const res = r[reg9] | r[(ir >>> 6) & 7];
        r[reg9] = res; this.n = (res >>> 15) & 1; this.z = res === 0 ? 1 : 0;
      } else if (eop === 11) {
        const res = r[reg9] ^ r[(ir >>> 6) & 7];
        r[reg9] = res; this.n = (res >>> 15) & 1; this.z = res === 0 ? 1 : 0;
      } else if (eop === 7) {
        const res = (r[reg9] * r[(ir >>> 6) & 7]) & 0xFFFF;
        r[reg9] = res; this.n = (res >>> 15) & 1; this.z = res === 0 ? 1 : 0;
      } else if (eop === 8 && r[(ir >>> 6) & 7] !== 0) {
        const res = Math.trunc(((r[reg9] << 16) >> 16) / ((r[(ir >>> 6) & 7] << 16) >> 16)) & 0xFFFF;
        r[reg9] = res; this.n = (res >>> 15) & 1; this.z = res === 0 ? 1 : 0;
      } else if (eop === 9 && r[(ir >>> 6) & 7] !== 0) {
        const res = (((r[reg9] << 16) >> 16) % ((r[(ir >>> 6) & 7] << 16) >> 16)) & 0xFFFF;
        r[reg9] = res; this.n = (res >>> 15) & 1; this.z = res === 0 ? 1 : 0;
      } else if (eop === 5) {
        const ct = (ir >>> 5) & 0xF, val = r[reg9];
        this.c = (val >> (16 - ct)) & 1;
        const res = ((val << ct) | (val >> (16 - ct))) & 0xFFFF;
        r[reg9] = res; this.n = (res >>> 15) & 1; this.z = res === 0 ? 1 : 0;
      } else if (eop === 6) {
        const ct = (ir >>> 5) & 0xF, val = r[reg9];
        this.c = (val >> (ct - 1)) & 1;
        const res = ((val >> ct) | (val << (16 - ct))) & 0xFFFF;
        r[reg9] = res; this.n = (res >>> 15) & 1; this.z = res === 0 ? 1 : 0;
      } else {
        this.dr = reg9; this.sr = reg9; this.sr1 = (ir >>> 6) & 7;
        this.eopcode = eop;
        this.executeCase10();
      }
      break;
    }
    case 11: { // SUB
      const dr = (ir >>> 9) & 7;
      const x = r[(ir >>> 6) & 7];
      const y = (ir & 0x20) ? (((ir << 27) >> 27) & 0xFFFF) : r[ir & 7];
      const uy = (-y) & 0xFFFF;
      const sum = x + uy;
      const res = sum & 0xFFFF;
      this.n = (res >>> 15) & 1;
      this.z = res === 0 ? 1 : 0;
      this.c = (sum >>> 16) & 1;
      this.v = ((~(x ^ uy) & (x ^ res)) >>> 15) & 1;
      r[dr] = res;
      break;
    }
    case 12: // JMP / RET
      this.pc = (r[(ir >>> 6) & 7] + ((ir << 26) >> 26)) & 0xFFFF;
      break;
    case 13: // MVI
      r[(ir >>> 9) & 7] = ((ir << 23) >> 23) & 0xFFFF;
      break;
    case 14: // LEA
      r[(ir >>> 9) & 7] = (this.pc + ((ir << 23) >> 23)) & 0xFFFF;
      break;
    default: { // TRAP
      const tv = ir & 0xFF;
      if (tv === TRAP_FARCALL) {
        const target = mem[this.pc];
        r[7] = (this.pc + 1) & 0xFFFF;
        this.pc = target;
      } else if (tv === TRAP_FARJUMP) {
        this.pc = mem[this.pc];
      } else if (isStack(tv)) {
        if (stackOp(mem, r, ir)) this.pc = r[7];
      } else if (tv === TRAP_FARLD) {
        r[(ir >>> 9) & 7] = mem[mem[this.pc]];
        this.pc = (this.pc + 1) & 0xFFFF;
      } else if (tv === TRAP_FARST) {
        const addr = mem[this.pc];
        mem[addr] = r[(ir >>> 9) & 7];
        if (addr > this.memMax) this.memMax = addr;
        this.pc = (this.pc + 1) & 0xFFFF;
      } else {
        const reg9 = (ir >>> 9) & 7;
        this.dr = reg9; this.sr = reg9; this.trapvec = tv;
        this.executeTRAP();
      }
      break;
    }
  }
  this.flagsSet = false;
  this.hasJumped = false;
  this.instructionsExecuted++;
  const sp = r[6];
  const stackSize = sp === 0 ? 0 : MAX_MEMORY - sp;
  if (stackSize > this.maxStackSize) this.maxStackSize = stackSize;
}

// ---- Hot Superblock JIT ----------------------------------------------------

function createJit(mem) {
  return {
    mem,
    blocks: new Array(MAX_MEMORY),
    hits: new Uint16Array(MAX_MEMORY),
    isCode: new Uint8Array(MAX_MEMORY),
    blockRanges: new Map(), // startPc -> endPc (exclusive)
    invalidate(addr) {
      if (!this.isCode[addr]) return;
      for (const [start, end] of this.blockRanges) {
        if (addr >= start && addr < end) {
          this.blocks[start] = undefined;
          this.hits[start] = 0;
          this.blockRanges.delete(start);
        }
      }
      let covered = 0;
      for (const [start, end] of this.blockRanges) {
        if (addr >= start && addr < end) { covered = 1; break; }
      }
      this.isCode[addr] = covered;
    },
  };
}

function brCondExpr(code) {
  switch (code) {
    case 0: return 'z===1';
    case 1: return 'z===0';
    case 2: return 'n===1';
    case 3: return 'n===z';
    case 4: return 'n!==v';
    case 5: return 'n===v&&z===0';
    case 6: return 'c===1';
    default: return 'true';
  }
}

function compileBlock(mem, startPc, jit) {
  // 1. Scan superblock: continue straight through conditional branches (emitting
  //    early side-exits), stopping on unconditional BR, BL/BLR, JMP/RET, TRAP,
  //    self-loop back-edge, or JIT_MAX_BLOCK instructions.
  const instrs = [];
  let pc = startPc;
  let endPc = startPc;
  let isSelfLoop = false;
  let selfLoopCond = '';
  let selfLoopFallPc = 0;

  while (instrs.length < JIT_MAX_BLOCK && pc < 0xFFFF) {
    const ir = mem[pc];
    const op = ir >>> 12;
    const nextPc = pc + 1;

    if (op === 15) {
      const tv = ir & 0xFF;
      if ((tv === TRAP_FARCALL || tv === TRAP_FARJUMP) && nextPc < 0xFFFF) {
        const target = mem[nextPc];
        instrs.push({ pc, nextPc, ir, op, tv, target });
        endPc = nextPc + 1;
        break;
      }
      if (isStack(tv)) {
        instrs.push({ pc, nextPc, ir, op, tv });
        pc = endPc = nextPc;
        if (tv >= RETM) break;
        continue;
      }
      if ((tv === TRAP_FARLD || tv === TRAP_FARST) && nextPc < 0xFFFF) {
        pc = endPc = nextPc + 1;
        instrs.push({ pc: nextPc - 1, nextPc: pc, ir, op, tv, target: mem[nextPc] });
        continue;
      }
      break;
    }
    if (op === 10) {
      const eop = ir & 0x1F;
      if (eop > 12 && eop !== EOP_RAND) break;
      instrs.push({ pc, nextPc, ir, op, eop });
      pc = nextPc;
      endPc = pc;
      continue;
    }
    instrs.push({ pc, nextPc, ir, op });
    pc = nextPc;
    endPc = pc;

    if (op === 0) { // BR
      const code = (ir >>> 9) & 7;
      const target = (nextPc + ((ir << 23) >> 23)) & 0xFFFF;
      if (code === 7) {
        if (target === startPc) {
          isSelfLoop = true;
          selfLoopCond = 'true';
          selfLoopFallPc = nextPc & 0xFFFF;
        }
        break;
      }
      if (target === startPc) {
        isSelfLoop = true;
        selfLoopCond = brCondExpr(code);
        selfLoopFallPc = nextPc & 0xFFFF;
        break;
      }
      // Conditional branch elsewhere: side-exit and continue compiling fall-through
      continue;
    }
    if (op === 4 || op === 12) break; // BL/BLR/JMP/RET
  }

  const len = instrs.length;
  if (len === 0) {
    jit.blocks[startPc] = null;
    return null;
  }

  // Look up shared compiled function by exact (startPc, words[startPc..endPc)).
  let cacheKey = String(startPc);
  for (let a = startPc; a < endPc; a++) cacheKey += ',' + mem[a];
  let fn = fnCache.get(cacheKey);
  if (fn !== undefined) {
    for (let a = startPc; a < endPc; a++) jit.isCode[a] = 1;
    jit.blockRanges.set(startPc, endPc);
    jit.blocks[startPc] = fn;
    return fn;
  }

  // 2. Backward dead-flag liveness across the superblock.
  let needNZ = true;
  let needC = true;
  let needV = true;
  const emitNZ = new Uint8Array(len);
  const emitC = new Uint8Array(len);
  const emitV = new Uint8Array(len);

  const passes = isSelfLoop ? 2 : 1;
  for (let pass = 0; pass < passes; pass++) {
    if (pass === 1) {
      needNZ = true; needC = true; needV = true;
    }
    for (let i = len - 1; i >= 0; i--) {
      const ins = instrs[i];
      const op = ins.op;
      if (op === 0) {
        const code = (ins.ir >>> 9) & 7;
        if (code !== 7) {
          // Conditional branch (side-exit or loop back-edge): all flags live-out on taken exit
          needNZ = true; needC = true; needV = true;
        }
      } else if (op === 1 || op === 8 || op === 11) {
        emitNZ[i] = needNZ ? 1 : 0;
        emitC[i] = needC ? 1 : 0;
        emitV[i] = needV ? 1 : 0;
        needNZ = false; needC = false; needV = false;
      } else if (op === 5 || op === 9) {
        emitNZ[i] = needNZ ? 1 : 0;
        needNZ = false;
      } else if (op === 10) {
        const eop = ins.eop;
        if (eop === 2 || eop === 3 || eop === 4 || eop === 5 || eop === 6) {
          emitNZ[i] = needNZ ? 1 : 0;
          emitC[i] = needC ? 1 : 0;
          needNZ = false; needC = false;
        } else if (eop === 7 || eop === 8 || eop === 9 || eop === 10 || eop === 11) {
          emitNZ[i] = needNZ ? 1 : 0;
          needNZ = false;
        } else if (eop === 0) {
          needNZ = true; needC = true; needV = true;
        }
        if (eop === 8 || eop === 9) {
          needNZ = true; needC = true; needV = true;
        }
      } else if (op === 3 || op === 7 || ins.tv === TRAP_FARST || (ins.tv & 0xF0) === PUSHM) {
        needNZ = true; needC = true; needV = true;
      }
    }
  }

  let readsFlags = false;
  let writesN = false, writesZ = false, writesC = false, writesV = false;
  for (let i = 0; i < len; i++) {
    const ins = instrs[i];
    if (ins.op === 0 && ((ins.ir >>> 9) & 7) !== 7) readsFlags = true;
    if (emitNZ[i]) { writesN = true; writesZ = true; }
    if (emitC[i]) writesC = true;
    if (emitV[i]) writesV = true;
  }

  // 3. Emit JS code.
  const lines = [];
  if (readsFlags || writesN || writesZ || writesC || writesV) {
    lines.push('let n=s.n,z=s.z,c=s.c,v=s.v;');
  }
  lines.push('let t,x,y,sum,res,addr,sp;');

  const flushFlags = () => {
    const f = [];
    if (writesN) f.push('s.n=n;');
    if (writesZ) f.push('s.z=z;');
    if (writesC) f.push('s.c=c;');
    if (writesV) f.push('s.v=v;');
    return f.join('');
  };

  if (isSelfLoop) {
    lines.push('let done=0;');
    lines.push(`while(done+${len}<=rem){`);
  }

  const stepExpr = (i) => (isSelfLoop ? `done+${i}` : `${i}`);

  const emitStackCheck = (regExpr) => {
    lines.push(`if(${regExpr}!==0){t=65536-${regExpr};if(t>s.maxStack)s.maxStack=t;}`);
  };

  const emitLoad = (dr, addr) => {
    lines.push(`r[${dr}]=mem[${addr}];`);
    if (dr === 6) emitStackCheck('r[6]');
  };
  const emitStore = (sr, addr, ins, i) => {
    lines.push(`mem[${addr}]=r[${sr}];if(${addr}>s.memMax)s.memMax=${addr};`);
    lines.push(`if(isCode[${addr}]){jit.invalidate(${addr});${flushFlags()}s.pc=${ins.nextPc & 0xFFFF};return ${stepExpr(i + 1)};}`);
  };

  for (let i = 0; i < len; i++) {
    const ins = instrs[i];
    const ir = ins.ir;
    const op = ins.op;
    const dr = (ir >>> 9) & 7;
    const sr1 = (ir >>> 6) & 7;
    const sr2 = ir & 7;
    const eNZ = emitNZ[i] !== 0;
    const eC = emitC[i] !== 0;
    const eV = emitV[i] !== 0;

    switch (op) {
      case 0: { // BR
        const code = dr;
        const target = (ins.nextPc + ((ir << 23) >> 23)) & 0xFFFF;
        if (i === len - 1 && isSelfLoop) {
          lines.push(`done+=${len};`);
          if (selfLoopCond !== 'true') {
            lines.push(`if(!(${selfLoopCond})){${flushFlags()}s.pc=${selfLoopFallPc};return done;}`);
          }
        } else if (code === 7) {
          lines.push(`${flushFlags()}s.pc=${target};return ${stepExpr(i + 1)};`);
        } else if (i === len - 1) {
          lines.push(`${flushFlags()}s.pc=(${brCondExpr(code)})?${target}:${ins.nextPc & 0xFFFF};return ${stepExpr(len)};`);
        } else {
          // Mid-superblock conditional side-exit
          lines.push(`if(${brCondExpr(code)}){${flushFlags()}s.pc=${target};return ${stepExpr(i + 1)};}`);
        }
        break;
      }
      case 1: { // ADD
        const isImm = (ir & 0x20) !== 0;
        const yExpr = isImm ? `${((ir << 27) >> 27) & 0xFFFF}` : `r[${sr2}]`;
        if (eC || eV) {
          lines.push(`x=r[${sr1}];y=${yExpr};sum=x+y;res=sum&65535;r[${dr}]=res;`);
          if (eNZ) lines.push('n=(res>>>15)&1;z=res===0?1:0;');
          if (eC) lines.push('c=(sum>>>16)&1;');
          if (eV) lines.push('v=((~(x^y)&(x^res))>>>15)&1;');
        } else if (eNZ) {
          lines.push(`res=(r[${sr1}]+${yExpr})&65535;r[${dr}]=res;n=(res>>>15)&1;z=res===0?1:0;`);
        } else {
          lines.push(`r[${dr}]=(r[${sr1}]+${yExpr})&65535;`);
        }
        if (dr === 6) emitStackCheck('r[6]');
        break;
      }
      case 2: { // LD
        emitLoad(dr, (ins.nextPc + ((ir << 23) >> 23)) & 0xFFFF);
        break;
      }
      case 3: { // ST
        emitStore(dr, (ins.nextPc + ((ir << 23) >> 23)) & 0xFFFF, ins, i);
        break;
      }
      case 4: { // BL / BLR
        const isBL = (ir & 0x800) !== 0;
        lines.push(`r[7]=${ins.nextPc & 0xFFFF};`);
        if (isBL) {
          const target = (ins.nextPc + ((ir << 21) >> 21)) & 0xFFFF;
          lines.push(`${flushFlags()}s.pc=${target};return ${stepExpr(i + 1)};`);
        } else {
          const off6 = (ir << 26) >> 26;
          lines.push(`${flushFlags()}s.pc=(r[${sr1}]+(${off6}))&65535;return ${stepExpr(i + 1)};`);
        }
        break;
      }
      case 5: { // AND
        const isImm = (ir & 0x20) !== 0;
        const yExpr = isImm ? `${((ir << 27) >> 27) & 0xFFFF}` : `r[${sr2}]`;
        if (eNZ) {
          lines.push(`res=r[${sr1}]&${yExpr};r[${dr}]=res;n=(res>>>15)&1;z=res===0?1:0;`);
        } else {
          lines.push(`r[${dr}]=r[${sr1}]&${yExpr};`);
        }
        if (dr === 6) emitStackCheck('r[6]');
        break;
      }
      case 6: { // LDR
        const off6 = (ir << 26) >> 26;
        const aExpr = off6 === 0 ? `r[${sr1}]` : `(r[${sr1}]+(${off6}))&65535`;
        lines.push(`r[${dr}]=mem[${aExpr}];`);
        if (dr === 6) emitStackCheck('r[6]');
        break;
      }
      case 7: { // STR
        const off6 = (ir << 26) >> 26;
        const aExpr = off6 === 0 ? `r[${sr1}]` : `(r[${sr1}]+(${off6}))&65535`;
        lines.push(`addr=${aExpr};mem[addr]=r[${dr}];`);
        lines.push(`if(isCode[addr]){jit.invalidate(addr);${flushFlags()}s.pc=${ins.nextPc & 0xFFFF};return ${stepExpr(i + 1)};}`);
        break;
      }
      case 8: { // CMP
        if (eNZ || eC || eV) {
          const isImm = (ir & 0x20) !== 0;
          if (isImm) {
            const uy = (-(((ir << 27) >> 27) & 0xFFFF)) & 0xFFFF;
            lines.push(`x=r[${sr1}];sum=x+${uy};res=sum&65535;`);
            if (eNZ) lines.push('n=(res>>>15)&1;z=res===0?1:0;');
            if (eC) lines.push('c=(sum>>>16)&1;');
            if (eV) lines.push(`v=((~(x^${uy})&(x^res))>>>15)&1;`);
          } else {
            lines.push(`x=r[${sr1}];y=(-r[${sr2}])&65535;sum=x+y;res=sum&65535;`);
            if (eNZ) lines.push('n=(res>>>15)&1;z=res===0?1:0;');
            if (eC) lines.push('c=(sum>>>16)&1;');
            if (eV) lines.push('v=((~(x^y)&(x^res))>>>15)&1;');
          }
        }
        break;
      }
      case 9: { // NOT
        if (eNZ) {
          lines.push(`res=(~r[${sr1}])&65535;r[${dr}]=res;n=(res>>>15)&1;z=res===0?1:0;`);
        } else {
          lines.push(`r[${dr}]=(~r[${sr1}])&65535;`);
        }
        if (dr === 6) emitStackCheck('r[6]');
        break;
      }
      case 10: { // Extended
        const eop = ins.eop;
        const ct = (ir >>> 5) & 0xF;
        if (eop === 0) {
          lines.push(`sp=(r[6]-1)&65535;r[6]=sp;mem[sp]=r[${dr}];`);
          emitStackCheck('sp');
          lines.push(`if(isCode[sp]){jit.invalidate(sp);${flushFlags()}s.pc=${ins.nextPc & 0xFFFF};return ${stepExpr(i + 1)};}`);
        } else if (eop === 1) {
          lines.push(`r[${dr}]=mem[r[6]];r[6]=(r[6]+1)&65535;`);
          if (dr === 6) emitStackCheck('r[6]');
        } else if (eop === 12) {
          lines.push(`r[${dr}]=r[${sr1}];`);
          if (dr === 6) emitStackCheck('r[6]');
        } else if (eop === 4) {
          lines.push(`t=r[${dr}];res=(t<<${ct})&65535;r[${dr}]=res;`);
          if (eC) lines.push(`c=(t>>${16 - ct})&1;`);
          if (eNZ) lines.push('n=(res>>>15)&1;z=res===0?1:0;');
          if (dr === 6) emitStackCheck('r[6]');
        } else if (eop === 2) {
          lines.push(`t=r[${dr}];res=t>>>${ct};r[${dr}]=res;`);
          if (eC) lines.push(`c=(t>>${ct - 1})&1;`);
          if (eNZ) lines.push('n=(res>>>15)&1;z=res===0?1:0;');
          if (dr === 6) emitStackCheck('r[6]');
        } else if (eop === 3) {
          lines.push(`t=r[${dr}];res=((t>>${ct})|((t&32768)?(65535<<${16 - ct}):0))&65535;r[${dr}]=res;`);
          if (eC) lines.push(`c=(t>>${ct - 1})&1;`);
          if (eNZ) lines.push('n=(res>>>15)&1;z=res===0?1:0;');
          if (dr === 6) emitStackCheck('r[6]');
        } else if (eop === 5) {
          lines.push(`t=r[${dr}];res=((t<<${ct})|(t>>${16 - ct}))&65535;r[${dr}]=res;`);
          if (eC) lines.push(`c=(t>>${16 - ct})&1;`);
          if (eNZ) lines.push('n=(res>>>15)&1;z=res===0?1:0;');
          if (dr === 6) emitStackCheck('r[6]');
        } else if (eop === 6) {
          lines.push(`t=r[${dr}];res=((t>>${ct})|(t<<${16 - ct}))&65535;r[${dr}]=res;`);
          if (eC) lines.push(`c=(t>>${ct - 1})&1;`);
          if (eNZ) lines.push('n=(res>>>15)&1;z=res===0?1:0;');
          if (dr === 6) emitStackCheck('r[6]');
        } else if (eop === 7) {
          if (eNZ) lines.push(`res=(r[${dr}]*r[${sr1}])&65535;r[${dr}]=res;n=(res>>>15)&1;z=res===0?1:0;`);
          else lines.push(`r[${dr}]=(r[${dr}]*r[${sr1}])&65535;`);
          if (dr === 6) emitStackCheck('r[6]');
        } else if (eop === 8) {
          lines.push(`if(r[${sr1}]===0){${flushFlags()}s.pc=${ins.pc};return ${stepExpr(i)};}`);
          lines.push(`res=Math.trunc(((r[${dr}]<<16)>>16)/((r[${sr1}]<<16)>>16))&65535;r[${dr}]=res;`);
          if (eNZ) lines.push('n=(res>>>15)&1;z=res===0?1:0;');
          if (dr === 6) emitStackCheck('r[6]');
        } else if (eop === 9) {
          lines.push(`if(r[${sr1}]===0){${flushFlags()}s.pc=${ins.pc};return ${stepExpr(i)};}`);
          lines.push(`res=(((r[${dr}]<<16)>>16)%((r[${sr1}]<<16)>>16))&65535;r[${dr}]=res;`);
          if (eNZ) lines.push('n=(res>>>15)&1;z=res===0?1:0;');
          if (dr === 6) emitStackCheck('r[6]');
        } else if (eop === 10) {
          if (eNZ) lines.push(`res=r[${dr}]|r[${sr1}];r[${dr}]=res;n=(res>>>15)&1;z=res===0?1:0;`);
          else lines.push(`r[${dr}]|=r[${sr1}];`);
          if (dr === 6) emitStackCheck('r[6]');
        } else if (eop === 11) {
          if (eNZ) lines.push(`res=r[${dr}]^r[${sr1}];r[${dr}]=res;n=(res>>>15)&1;z=res===0?1:0;`);
          else lines.push(`r[${dr}]^=r[${sr1}];`);
          if (dr === 6) emitStackCheck('r[6]');
        } else if (eop === EOP_RAND) {
          lines.push(`t=(48271*s.seed+10139)&65535;t^=(t<<13)&65535;t^=(t>>17)&65535;t^=(t<<5)&65535;s.seed=t;`);
          lines.push(`x=r[${dr}];y=r[${sr1}];r[${dr}]=x<=y?(t%(y-x+1))+x:(t%(x-y+1))+y;`);
          if (dr === 6) emitStackCheck('r[6]');
        }
        break;
      }
      case 11: { // SUB
        const isImm = (ir & 0x20) !== 0;
        if (isImm) {
          const uy = (-(((ir << 27) >> 27) & 0xFFFF)) & 0xFFFF;
          if (eC || eV) {
            lines.push(`x=r[${sr1}];sum=x+${uy};res=sum&65535;r[${dr}]=res;`);
            if (eNZ) lines.push('n=(res>>>15)&1;z=res===0?1:0;');
            if (eC) lines.push('c=(sum>>>16)&1;');
            if (eV) lines.push(`v=((~(x^${uy})&(x^res))>>>15)&1;`);
          } else if (eNZ) {
            lines.push(`res=(r[${sr1}]+${uy})&65535;r[${dr}]=res;n=(res>>>15)&1;z=res===0?1:0;`);
          } else {
            lines.push(`r[${dr}]=(r[${sr1}]+${uy})&65535;`);
          }
        } else {
          if (eC || eV) {
            lines.push(`x=r[${sr1}];y=(-r[${sr2}])&65535;sum=x+y;res=sum&65535;r[${dr}]=res;`);
            if (eNZ) lines.push('n=(res>>>15)&1;z=res===0?1:0;');
            if (eC) lines.push('c=(sum>>>16)&1;');
            if (eV) lines.push('v=((~(x^y)&(x^res))>>>15)&1;');
          } else if (eNZ) {
            lines.push(`res=(r[${sr1}]-r[${sr2}])&65535;r[${dr}]=res;n=(res>>>15)&1;z=res===0?1:0;`);
          } else {
            lines.push(`r[${dr}]=(r[${sr1}]-r[${sr2}])&65535;`);
          }
        }
        if (dr === 6) emitStackCheck('r[6]');
        break;
      }
      case 12: { // JMP / RET
        const off6 = (ir << 26) >> 26;
        const tExpr = off6 === 0 ? `r[${sr1}]` : `(r[${sr1}]+(${off6}))&65535`;
        lines.push(`${flushFlags()}s.pc=${tExpr};return ${stepExpr(i + 1)};`);
        break;
      }
      case 13: { // MVI
        const imm9 = ((ir << 23) >> 23) & 0xFFFF;
        lines.push(`r[${dr}]=${imm9};`);
        if (dr === 6) emitStackCheck(`${imm9}`);
        break;
      }
      case 14: { // LEA
        const val = (ins.nextPc + ((ir << 23) >> 23)) & 0xFFFF;
        lines.push(`r[${dr}]=${val};`);
        if (dr === 6) emitStackCheck(`${val}`);
        break;
      }
      case 15: { // FARCALL / FARJUMP / FARLD / FARST / PUSHM / POPM / RETM
        if (isStack(ins.tv)) {
          const regs = listOf(ir), n = regs.length, push = (ins.tv & 0xF0) === PUSHM;
          lines.push('sp=r[6];');
          if (push) {
            const at = k => `(sp-${k + 1})&65535`;
            regs.forEach((x, k) => lines.push(`mem[${at(k)}]=r[${x}];`));
            lines.push(`r[6]=(sp-${n})&65535;`);
            emitStackCheck('r[6]');
            if (n) lines.push(`if(${regs.map((_, k) => `isCode[${at(k)}]`).join('|')}){${regs.map((_, k) => `jit.invalidate(${at(k)});`).join('')}${flushFlags()}s.pc=${ins.nextPc & 0xFFFF};return ${stepExpr(i + 1)};}`);
          } else {
            regs.forEach((x, k) => lines.push(`r[${x}]=mem[(sp+${n - 1 - k})&65535];`));
            lines.push(`r[6]=(sp+${n})&65535;`);
            if (ins.tv >= RETM) lines.push(`${flushFlags()}s.pc=r[7];return ${stepExpr(i + 1)};`);
          }
          break;
        }
        if (ins.tv === TRAP_FARLD) { emitLoad(dr, ins.target); break; }
        if (ins.tv === TRAP_FARST) { emitStore(dr, ins.target, ins, i); break; }
        if (ins.tv === TRAP_FARCALL) {
          lines.push(`r[7]=${(ins.nextPc + 1) & 0xFFFF};`);
        }
        lines.push(`${flushFlags()}s.pc=${ins.target};return ${stepExpr(i + 1)};`);
        break;
      }
    }
  }

  const lastOp = instrs[len - 1].op;
  if (isSelfLoop) {
    lines.push('}');
    lines.push(`${flushFlags()}s.pc=${startPc};return done;`);
  } else if (lastOp !== 0 && lastOp !== 4 && lastOp !== 12 && (lastOp !== 15 || (instrs[len - 1].tv !== TRAP_FARCALL && instrs[len - 1].tv !== TRAP_FARJUMP))) {
    lines.push(`${flushFlags()}s.pc=${endPc & 0xFFFF};return ${len};`);
  }

  fn = new Function('mem', 'r', 's', 'isCode', 'jit', 'rem', lines.join('\n'));
  fn.len = len;

  if (fnCache.size >= FN_CACHE_MAX) fnCache.clear();
  fnCache.set(cacheKey, fn);

  for (let a = startPc; a < endPc; a++) jit.isCode[a] = 1;
  jit.blockRanges.set(startPc, endPc);
  jit.blocks[startPc] = fn;
  return fn;
}

// ---- Batch runner (uses JIT when hot === null, fast interpreter otherwise) ---

function fastRun(it, maxSteps, hot = null) {
  const mem = it.mem;
  const r = it.r;
  const unlimited = maxSteps <= 0;

  if (hot !== null) {
    return fastRunInterpreted(it, mem, r, maxSteps, hot);
  }

  let jit = it._jit;
  if (!jit || jit.mem !== mem) {
    jit = createJit(mem);
    it._jit = jit;
  }
  const blocks = jit.blocks;
  const hits = jit.hits;
  const isCode = jit.isCode;

  const s = {
    pc: it.pc,
    n: it.n,
    z: it.z,
    c: it.c,
    v: it.v,
    memMax: it.memMax,
    maxStack: it.maxStackSize,
    seed: it.seed | 0,
  };

  let total = 0;
  let pending = 0;
  let synced = false;

  try {
    while (it.running && (unlimited || total + pending < maxSteps)) {
      const pc = s.pc;
      let blk = blocks[pc];
      if (blk !== undefined) {
        if (blk !== null) {
          const rem = unlimited ? 0x3FFFFFFF : (maxSteps - (total + pending));
          if (blk.len <= rem) {
            const ran = blk(mem, r, s, isCode, jit, rem);
            if (ran > 0) {
              pending += ran;
              continue;
            }
          }
        }
      } else {
        const h = hits[pc] + 1;
        hits[pc] = h;
        if (h === JIT_THRESHOLD) {
          blk = compileBlock(mem, pc, jit);
          if (blk !== null) {
            const rem = unlimited ? 0x3FFFFFFF : (maxSteps - (total + pending));
            if (blk.len <= rem) {
              const ran = blk(mem, r, s, isCode, jit, rem);
              if (ran > 0) {
                pending += ran;
                continue;
              }
            }
          }
        }
      }

      const ir = mem[pc];
      s.pc = (pc + 1) & 0xFFFF;
      const op = ir >>> 12;

      switch (op) {
        case 0: {
          const code = (ir >>> 9) & 7;
          if (
            code === 7 ||
            (code === 0 ? s.z === 1 :
             code === 1 ? s.z === 0 :
             code === 2 ? s.n === 1 :
             code === 3 ? s.n === s.z :
             code === 4 ? s.n !== s.v :
             code === 5 ? (s.n === s.v && s.z === 0) :
             s.c === 1)
          ) {
            s.pc = (s.pc + ((ir << 23) >> 23)) & 0xFFFF;
          }
          break;
        }
        case 1: {
          const dr = (ir >>> 9) & 7;
          const x = r[(ir >>> 6) & 7];
          const y = (ir & 0x20) ? (((ir << 27) >> 27) & 0xFFFF) : r[ir & 7];
          const sum = x + y;
          const res = sum & 0xFFFF;
          s.n = (res >>> 15) & 1; s.z = res === 0 ? 1 : 0;
          s.c = (sum >>> 16) & 1; s.v = ((~(x ^ y) & (x ^ res)) >>> 15) & 1;
          r[dr] = res;
          if (dr === 6 && res !== 0) { const ss = MAX_MEMORY - res; if (ss > s.maxStack) s.maxStack = ss; }
          break;
        }
        case 2: {
          const dr = (ir >>> 9) & 7;
          const val = mem[(s.pc + ((ir << 23) >> 23)) & 0xFFFF];
          r[dr] = val;
          if (dr === 6 && val !== 0) { const ss = MAX_MEMORY - val; if (ss > s.maxStack) s.maxStack = ss; }
          break;
        }
        case 3: {
          const addr = (s.pc + ((ir << 23) >> 23)) & 0xFFFF;
          mem[addr] = r[(ir >>> 9) & 7];
          if (addr > s.memMax) s.memMax = addr;
          if (isCode[addr]) jit.invalidate(addr);
          break;
        }
        case 4:
          r[7] = s.pc;
          s.pc = (ir & 0x800)
            ? ((s.pc + ((ir << 21) >> 21)) & 0xFFFF)
            : ((r[(ir >>> 6) & 7] + ((ir << 26) >> 26)) & 0xFFFF);
          break;
        case 5: {
          const dr = (ir >>> 9) & 7;
          const x = r[(ir >>> 6) & 7];
          const res = ((ir & 0x20) ? (x & ((ir << 27) >> 27)) : (x & r[ir & 7])) & 0xFFFF;
          r[dr] = res;
          s.n = (res >>> 15) & 1; s.z = res === 0 ? 1 : 0;
          if (dr === 6 && res !== 0) { const ss = MAX_MEMORY - res; if (ss > s.maxStack) s.maxStack = ss; }
          break;
        }
        case 6: {
          const dr = (ir >>> 9) & 7;
          const val = mem[(r[(ir >>> 6) & 7] + ((ir << 26) >> 26)) & 0xFFFF];
          r[dr] = val;
          if (dr === 6 && val !== 0) { const ss = MAX_MEMORY - val; if (ss > s.maxStack) s.maxStack = ss; }
          break;
        }
        case 7: {
          const addr = (r[(ir >>> 6) & 7] + ((ir << 26) >> 26)) & 0xFFFF;
          mem[addr] = r[(ir >>> 9) & 7];
          if (isCode[addr]) jit.invalidate(addr);
          break;
        }
        case 8: {
          const x = r[(ir >>> 6) & 7];
          const y = (ir & 0x20) ? (((ir << 27) >> 27) & 0xFFFF) : r[ir & 7];
          const uy = (-y) & 0xFFFF;
          const sum = x + uy;
          const res = sum & 0xFFFF;
          s.n = (res >>> 15) & 1; s.z = res === 0 ? 1 : 0;
          s.c = (sum >>> 16) & 1; s.v = ((~(x ^ uy) & (x ^ res)) >>> 15) & 1;
          break;
        }
        case 9: {
          const dr = (ir >>> 9) & 7;
          const res = (~r[(ir >>> 6) & 7]) & 0xFFFF;
          r[dr] = res;
          s.n = (res >>> 15) & 1; s.z = res === 0 ? 1 : 0;
          if (dr === 6 && res !== 0) { const ss = MAX_MEMORY - res; if (ss > s.maxStack) s.maxStack = ss; }
          break;
        }
        case 10: {
          const eop = ir & 0x1F;
          const reg9 = (ir >>> 9) & 7;
          if (eop === 0) {
            const sp = (r[6] - 1) & 0xFFFF;
            r[6] = sp;
            mem[sp] = r[reg9];
            if (sp !== 0) { const ss = MAX_MEMORY - sp; if (ss > s.maxStack) s.maxStack = ss; }
            if (isCode[sp]) jit.invalidate(sp);
          } else if (eop === 1) {
            r[reg9] = mem[r[6]];
            r[6] = (r[6] + 1) & 0xFFFF;
            if (reg9 === 6 && r[6] !== 0) { const ss = MAX_MEMORY - r[6]; if (ss > s.maxStack) s.maxStack = ss; }
          } else if (eop === 12) {
            const val = r[(ir >>> 6) & 7];
            r[reg9] = val;
            if (reg9 === 6 && val !== 0) { const ss = MAX_MEMORY - val; if (ss > s.maxStack) s.maxStack = ss; }
          } else if (eop === EOP_RAND) {
            let sd = (48271 * s.seed + 10139) & 0xFFFF;
            sd ^= (sd << 13) & 0xFFFF;
            sd ^= (sd >> 17) & 0xFFFF;
            sd ^= (sd << 5) & 0xFFFF;
            s.seed = sd;
            const sr1 = (ir >>> 6) & 7;
            const a = r[reg9], b = r[sr1];
            r[reg9] = a <= b ? (sd % (b - a + 1)) + a : (sd % (a - b + 1)) + b;
            if (reg9 === 6 && r[6] !== 0) { const ss = MAX_MEMORY - r[6]; if (ss > s.maxStack) s.maxStack = ss; }
          } else if (eop === 4) {
            const ct = (ir >>> 5) & 0xF, val = r[reg9];
            s.c = (val >> (16 - ct)) & 1;
            const res = (val << ct) & 0xFFFF;
            r[reg9] = res; s.n = (res >>> 15) & 1; s.z = res === 0 ? 1 : 0;
          } else if (eop === 2) {
            const ct = (ir >>> 5) & 0xF, val = r[reg9];
            s.c = (val >> (ct - 1)) & 1;
            const res = val >>> ct;
            r[reg9] = res; s.n = (res >>> 15) & 1; s.z = res === 0 ? 1 : 0;
          } else if (eop === 3) {
            const ct = (ir >>> 5) & 0xF, val = r[reg9];
            s.c = (val >> (ct - 1)) & 1;
            const res = ((val >> ct) | ((val & 0x8000) ? (0xFFFF << (16 - ct)) : 0)) & 0xFFFF;
            r[reg9] = res; s.n = (res >>> 15) & 1; s.z = res === 0 ? 1 : 0;
          } else if (eop === 10) {
            const res = r[reg9] | r[(ir >>> 6) & 7];
            r[reg9] = res; s.n = (res >>> 15) & 1; s.z = res === 0 ? 1 : 0;
          } else if (eop === 11) {
            const res = r[reg9] ^ r[(ir >>> 6) & 7];
            r[reg9] = res; s.n = (res >>> 15) & 1; s.z = res === 0 ? 1 : 0;
          } else if (eop === 7) {
            const res = (r[reg9] * r[(ir >>> 6) & 7]) & 0xFFFF;
            r[reg9] = res; s.n = (res >>> 15) & 1; s.z = res === 0 ? 1 : 0;
          } else if (eop === 8 && r[(ir >>> 6) & 7] !== 0) {
            const res = Math.trunc(((r[reg9] << 16) >> 16) / ((r[(ir >>> 6) & 7] << 16) >> 16)) & 0xFFFF;
            r[reg9] = res; s.n = (res >>> 15) & 1; s.z = res === 0 ? 1 : 0;
          } else if (eop === 9 && r[(ir >>> 6) & 7] !== 0) {
            const res = (((r[reg9] << 16) >> 16) % ((r[(ir >>> 6) & 7] << 16) >> 16)) & 0xFFFF;
            r[reg9] = res; s.n = (res >>> 15) & 1; s.z = res === 0 ? 1 : 0;
          } else if (eop === 5) {
            const ct = (ir >>> 5) & 0xF, val = r[reg9];
            s.c = (val >> (16 - ct)) & 1;
            const res = ((val << ct) | (val >> (16 - ct))) & 0xFFFF;
            r[reg9] = res; s.n = (res >>> 15) & 1; s.z = res === 0 ? 1 : 0;
          } else if (eop === 6) {
            const ct = (ir >>> 5) & 0xF, val = r[reg9];
            s.c = (val >> (ct - 1)) & 1;
            const res = ((val >> ct) | (val << (16 - ct))) & 0xFFFF;
            r[reg9] = res; s.n = (res >>> 15) & 1; s.z = res === 0 ? 1 : 0;
          } else {
            it.pc = s.pc; it.ir = ir;
            it.n = s.n; it.z = s.z; it.c = s.c; it.v = s.v;
            it.memMax = s.memMax; it.maxStackSize = s.maxStack; it.seed = s.seed;
            it.instructionsExecuted += pending; total += pending; pending = 0;
            it.dr = reg9; it.sr = reg9; it.sr1 = (ir >>> 6) & 7; it.eopcode = eop;
            synced = true;
            it.executeCase10();
            s.pc = it.pc; s.n = it.n; s.z = it.z; s.c = it.c; s.v = it.v;
            s.memMax = it.memMax; s.seed = it.seed | 0;
            synced = false;
          }
          if (reg9 === 6 && eop !== 0 && eop !== 1 && r[6] !== 0) {
            const ss = MAX_MEMORY - r[6]; if (ss > s.maxStack) s.maxStack = ss;
          }
          break;
        }
        case 11: {
          const dr = (ir >>> 9) & 7;
          const x = r[(ir >>> 6) & 7];
          const y = (ir & 0x20) ? (((ir << 27) >> 27) & 0xFFFF) : r[ir & 7];
          const uy = (-y) & 0xFFFF;
          const sum = x + uy;
          const res = sum & 0xFFFF;
          s.n = (res >>> 15) & 1; s.z = res === 0 ? 1 : 0;
          s.c = (sum >>> 16) & 1; s.v = ((~(x ^ uy) & (x ^ res)) >>> 15) & 1;
          r[dr] = res;
          if (dr === 6 && res !== 0) { const ss = MAX_MEMORY - res; if (ss > s.maxStack) s.maxStack = ss; }
          break;
        }
        case 12:
          s.pc = (r[(ir >>> 6) & 7] + ((ir << 26) >> 26)) & 0xFFFF;
          break;
        case 13: {
          const dr = (ir >>> 9) & 7;
          const val = ((ir << 23) >> 23) & 0xFFFF;
          r[dr] = val;
          if (dr === 6 && val !== 0) { const ss = MAX_MEMORY - val; if (ss > s.maxStack) s.maxStack = ss; }
          break;
        }
        case 14: {
          const dr = (ir >>> 9) & 7;
          const val = (s.pc + ((ir << 23) >> 23)) & 0xFFFF;
          r[dr] = val;
          if (dr === 6 && val !== 0) { const ss = MAX_MEMORY - val; if (ss > s.maxStack) s.maxStack = ss; }
          break;
        }
        default: { // TRAP
          const tv = ir & 0xFF;
          if (tv === TRAP_FARCALL) {
            const target = mem[s.pc];
            r[7] = (s.pc + 1) & 0xFFFF;
            s.pc = target;
            break;
          }
          if (tv === TRAP_FARJUMP) {
            s.pc = mem[s.pc];
            break;
          }
          if (isStack(tv)) {
            if (stackOp(mem, r, ir)) s.pc = r[7];
            if (tv < PUSHM + 16) {
              for (let n = listOf(ir).length, a = r[6]; n > 0; n--, a = (a + 1) & 0xFFFF) if (isCode[a]) jit.invalidate(a);
              if (r[6] !== 0) { const ss = MAX_MEMORY - r[6]; if (ss > s.maxStack) s.maxStack = ss; }
            }
            break;
          }
          const reg9 = (ir >>> 9) & 7;
          if (tv === TRAP_FARLD) {
            r[reg9] = mem[mem[s.pc]];
            s.pc = (s.pc + 1) & 0xFFFF;
            if (reg9 === 6 && r[6] !== 0) { const ss = MAX_MEMORY - r[6]; if (ss > s.maxStack) s.maxStack = ss; }
            break;
          }
          if (tv === TRAP_FARST) {
            const addr = mem[s.pc];
            mem[addr] = r[reg9];
            s.pc = (s.pc + 1) & 0xFFFF;
            if (addr > s.memMax) s.memMax = addr;
            if (isCode[addr]) jit.invalidate(addr);
            break;
          }
          it.pc = s.pc; it.ir = ir;
          it.n = s.n; it.z = s.z; it.c = s.c; it.v = s.v;
          it.memMax = s.memMax; it.maxStackSize = s.maxStack; it.seed = s.seed;
          it.instructionsExecuted += pending; total += pending; pending = 0;
          it.dr = reg9; it.sr = reg9; it.trapvec = tv;
          synced = true;
          it.executeTRAP();
          s.pc = it.pc; s.n = it.n; s.z = it.z; s.c = it.c; s.v = it.v;
          s.memMax = it.memMax; s.seed = it.seed | 0;
          if (tv === 10 && jit.blockRanges.size > 0) {
            jit.blocks.fill(undefined);
            jit.hits.fill(0);
            jit.isCode.fill(0);
            jit.blockRanges.clear();
          }
          synced = false;
          if (r[6] !== 0) { const ss = MAX_MEMORY - r[6]; if (ss > s.maxStack) s.maxStack = ss; }
          break;
        }
      }
      pending++;
    }
  } finally {
    if (!synced) {
      it.pc = s.pc;
      it.n = s.n; it.z = s.z; it.c = s.c; it.v = s.v;
      it.memMax = s.memMax; it.maxStackSize = s.maxStack; it.seed = s.seed;
      it.instructionsExecuted += pending;
      total += pending;
    }
  }
  return total;
}

// Fast inline interpreter loop for --profile (records exact hot[pc]++ per step)
function fastRunInterpreted(it, mem, r, maxSteps, hot) {
  let pc = it.pc, n = it.n, z = it.z, c = it.c, v = it.v;
  let memMax = it.memMax, maxStack = it.maxStackSize, seed = it.seed | 0;
  let total = 0, pending = 0, synced = false;
  const unlimited = maxSteps <= 0;

  try {
    while (it.running && (unlimited || total + pending < maxSteps)) {
      hot[pc]++;
      const ir = mem[pc];
      pc = (pc + 1) & 0xFFFF;
      const op = ir >>> 12;

      switch (op) {
        case 0: {
          const code = (ir >>> 9) & 7;
          if (
            code === 7 ||
            (code === 0 ? z === 1 : code === 1 ? z === 0 : code === 2 ? n === 1 :
             code === 3 ? n === z : code === 4 ? n !== v :
             code === 5 ? (n === v && z === 0) : c === 1)
          ) pc = (pc + ((ir << 23) >> 23)) & 0xFFFF;
          break;
        }
        case 1: {
          const dr = (ir >>> 9) & 7, x = r[(ir >>> 6) & 7];
          const y = (ir & 0x20) ? (((ir << 27) >> 27) & 0xFFFF) : r[ir & 7];
          const sum = x + y, res = sum & 0xFFFF;
          n = (res >>> 15) & 1; z = res === 0 ? 1 : 0;
          c = (sum >>> 16) & 1; v = ((~(x ^ y) & (x ^ res)) >>> 15) & 1;
          r[dr] = res;
          if (dr === 6 && res !== 0) { const ss = MAX_MEMORY - res; if (ss > maxStack) maxStack = ss; }
          break;
        }
        case 2: {
          const dr = (ir >>> 9) & 7, val = mem[(pc + ((ir << 23) >> 23)) & 0xFFFF];
          r[dr] = val;
          if (dr === 6 && val !== 0) { const ss = MAX_MEMORY - val; if (ss > maxStack) maxStack = ss; }
          break;
        }
        case 3: {
          const addr = (pc + ((ir << 23) >> 23)) & 0xFFFF;
          mem[addr] = r[(ir >>> 9) & 7];
          if (addr > memMax) memMax = addr;
          break;
        }
        case 4:
          r[7] = pc;
          pc = (ir & 0x800) ? ((pc + ((ir << 21) >> 21)) & 0xFFFF) : ((r[(ir >>> 6) & 7] + ((ir << 26) >> 26)) & 0xFFFF);
          break;
        case 5: {
          const dr = (ir >>> 9) & 7, x = r[(ir >>> 6) & 7];
          const res = ((ir & 0x20) ? (x & ((ir << 27) >> 27)) : (x & r[ir & 7])) & 0xFFFF;
          r[dr] = res; n = (res >>> 15) & 1; z = res === 0 ? 1 : 0;
          if (dr === 6 && res !== 0) { const ss = MAX_MEMORY - res; if (ss > maxStack) maxStack = ss; }
          break;
        }
        case 6: {
          const dr = (ir >>> 9) & 7, val = mem[(r[(ir >>> 6) & 7] + ((ir << 26) >> 26)) & 0xFFFF];
          r[dr] = val;
          if (dr === 6 && val !== 0) { const ss = MAX_MEMORY - val; if (ss > maxStack) maxStack = ss; }
          break;
        }
        case 7:
          mem[(r[(ir >>> 6) & 7] + ((ir << 26) >> 26)) & 0xFFFF] = r[(ir >>> 9) & 7];
          break;
        case 8: {
          const x = r[(ir >>> 6) & 7], y = (ir & 0x20) ? (((ir << 27) >> 27) & 0xFFFF) : r[ir & 7];
          const uy = (-y) & 0xFFFF, sum = x + uy, res = sum & 0xFFFF;
          n = (res >>> 15) & 1; z = res === 0 ? 1 : 0;
          c = (sum >>> 16) & 1; v = ((~(x ^ uy) & (x ^ res)) >>> 15) & 1;
          break;
        }
        case 9: {
          const dr = (ir >>> 9) & 7, res = (~r[(ir >>> 6) & 7]) & 0xFFFF;
          r[dr] = res; n = (res >>> 15) & 1; z = res === 0 ? 1 : 0;
          if (dr === 6 && res !== 0) { const ss = MAX_MEMORY - res; if (ss > maxStack) maxStack = ss; }
          break;
        }
        case 10: {
          const eop = ir & 0x1F, reg9 = (ir >>> 9) & 7;
          if (eop === 0) {
            const sp = (r[6] - 1) & 0xFFFF; r[6] = sp; mem[sp] = r[reg9];
            if (sp !== 0) { const ss = MAX_MEMORY - sp; if (ss > maxStack) maxStack = ss; }
          } else if (eop === 1) {
            r[reg9] = mem[r[6]]; r[6] = (r[6] + 1) & 0xFFFF;
            if (reg9 === 6 && r[6] !== 0) { const ss = MAX_MEMORY - r[6]; if (ss > maxStack) maxStack = ss; }
          } else if (eop === 12) {
            r[reg9] = r[(ir >>> 6) & 7];
          } else if (eop === EOP_RAND) {
            seed = (48271 * seed + 10139) & 0xFFFF;
            seed ^= (seed << 13) & 0xFFFF; seed ^= (seed >> 17) & 0xFFFF; seed ^= (seed << 5) & 0xFFFF;
            const a = r[reg9], b = r[(ir >>> 6) & 7];
            r[reg9] = a <= b ? (seed % (b - a + 1)) + a : (seed % (a - b + 1)) + b;
          } else {
            it.pc = pc; it.ir = ir; it.n = n; it.z = z; it.c = c; it.v = v;
            it.memMax = memMax; it.maxStackSize = maxStack; it.seed = seed;
            it.instructionsExecuted += pending; total += pending; pending = 0;
            it.dr = reg9; it.sr = reg9; it.sr1 = (ir >>> 6) & 7; it.eopcode = eop;
            synced = true;
            it.executeCase10();
            pc = it.pc; n = it.n; z = it.z; c = it.c; v = it.v; memMax = it.memMax; seed = it.seed | 0;
            synced = false;
          }
          if (reg9 === 6 && eop !== 0 && eop !== 1 && r[6] !== 0) {
            const ss = MAX_MEMORY - r[6]; if (ss > maxStack) maxStack = ss;
          }
          break;
        }
        case 11: {
          const dr = (ir >>> 9) & 7, x = r[(ir >>> 6) & 7];
          const y = (ir & 0x20) ? (((ir << 27) >> 27) & 0xFFFF) : r[ir & 7];
          const uy = (-y) & 0xFFFF, sum = x + uy, res = sum & 0xFFFF;
          n = (res >>> 15) & 1; z = res === 0 ? 1 : 0;
          c = (sum >>> 16) & 1; v = ((~(x ^ uy) & (x ^ res)) >>> 15) & 1;
          r[dr] = res;
          if (dr === 6 && res !== 0) { const ss = MAX_MEMORY - res; if (ss > maxStack) maxStack = ss; }
          break;
        }
        case 12:
          pc = (r[(ir >>> 6) & 7] + ((ir << 26) >> 26)) & 0xFFFF;
          break;
        case 13: {
          const dr = (ir >>> 9) & 7, val = ((ir << 23) >> 23) & 0xFFFF;
          r[dr] = val;
          if (dr === 6 && val !== 0) { const ss = MAX_MEMORY - val; if (ss > maxStack) maxStack = ss; }
          break;
        }
        case 14: {
          const dr = (ir >>> 9) & 7, val = (pc + ((ir << 23) >> 23)) & 0xFFFF;
          r[dr] = val;
          if (dr === 6 && val !== 0) { const ss = MAX_MEMORY - val; if (ss > maxStack) maxStack = ss; }
          break;
        }
        default: {
          const tv = ir & 0xFF;
          if (tv === TRAP_FARCALL) { r[7] = (pc + 1) & 0xFFFF; pc = mem[pc]; break; }
          if (tv === TRAP_FARJUMP) { pc = mem[pc]; break; }
          if (isStack(tv)) {
            if (stackOp(mem, r, ir)) pc = r[7];
            if (r[6] !== 0) { const ss = MAX_MEMORY - r[6]; if (ss > maxStack) maxStack = ss; }
            break;
          }
          const reg9 = (ir >>> 9) & 7;
          if (tv === TRAP_FARLD) {
            r[reg9] = mem[mem[pc]]; pc = (pc + 1) & 0xFFFF;
            if (reg9 === 6 && r[6] !== 0) { const ss = MAX_MEMORY - r[6]; if (ss > maxStack) maxStack = ss; }
            break;
          }
          if (tv === TRAP_FARST) {
            const addr = mem[pc];
            mem[addr] = r[reg9]; pc = (pc + 1) & 0xFFFF;
            if (addr > memMax) memMax = addr;
            break;
          }
          it.pc = pc; it.ir = ir; it.n = n; it.z = z; it.c = c; it.v = v;
          it.memMax = memMax; it.maxStackSize = maxStack; it.seed = seed;
          it.instructionsExecuted += pending; total += pending; pending = 0;
          it.dr = reg9; it.sr = reg9; it.trapvec = tv;
          synced = true;
          it.executeTRAP();
          pc = it.pc; n = it.n; z = it.z; c = it.c; v = it.v; memMax = it.memMax; seed = it.seed | 0;
          synced = false;
          if (r[6] !== 0) { const ss = MAX_MEMORY - r[6]; if (ss > maxStack) maxStack = ss; }
          break;
        }
      }
      pending++;
    }
  } finally {
    if (!synced) {
      it.pc = pc; it.n = n; it.z = z; it.c = c; it.v = v;
      it.memMax = memMax; it.maxStackSize = maxStack; it.seed = seed;
      it.instructionsExecuted += pending; total += pending;
    }
  }
  return total;
}

module.exports = { fastStep, fastRun };
