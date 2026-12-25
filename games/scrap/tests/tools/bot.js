'use strict';
// SCRAPCORE test bot: a runHeadless `policy` that plays whole runs from the
// VM's memory. record.js uses it to record the long replays of
// tests/recorded.test.json; balance checks can run it over many seeds.
//
// options.goal: 'win' (default) | 'switches' (depth 1: throw both gate switches)
//   | 'warden' (depth 1: destroy the Hatch Warden) | 'kiln' (depth 6: die to the Kiln Warden)
// options.keys: extra (view, bot) => key string | null, asked before every decision

const S = v => (v & 0x8000 ? v - 0x10000 : v);
const KEY = { '0,-1': 'k', '0,1': 'j', '-1,0': 'h', '1,0': 'l', '-1,-1': 'y', '1,-1': 'u', '-1,1': 'b', '1,1': 'n' };
const DIRS = Object.keys(KEY).map(s => s.split(',').map(Number));

class View {
  constructor(build, mem) {
    this.sym = build.symbols;
    this.d = build.defines;
    this.mem = mem;
  }
  get(label, i = 0) { return S(this.mem[this.sym[label] + i]); }
  rec(label, i, size) { const a = this.sym[label] + i * size; return Array.from(this.mem.slice(a, a + size), S); }
  get px() { return this.get('st_px'); }
  get py() { return this.get('st_py'); }
  kind(x, y) { return x < 0 || y < 0 || x >= 64 || y >= 24 ? 0 : this.mem[this.sym.st_map + y * 64 + x]; }
  fov(x, y) { return this.mem[this.sym.st_fov + y * 64 + x]; }
  part(id) { return this.rec('prt_catalog', id - 1, this.d.PART_SIZE); }
  // effective catalog record of a part with a modifier (mirrors prt_mod_info)
  slots() {
    return Array.from({ length: this.d.NUM_SLOTS }, (_, i) => this.owned('st_slots', i));
  }
  inv() { return Array.from({ length: this.d.NUM_INV }, (_, i) => this.owned('st_inv', i)); }
  owned(label, i) {
    const r = this.rec(label, i, this.d.SLOT_SIZE);
    return { i, id: r[0], hp: r[1], mod: r[2] };
  }
  items() {
    const d = this.d, out = [];
    for (let i = 0; i < d.MAX_ITEMS; i++) {
      const r = this.rec('st_items', i, d.ITEM_SIZE);
      if (r[0]) out.push({ i, id: r[d.I_PART], x: r[d.I_X], y: r[d.I_Y], hp: r[d.I_HP], mod: r[d.I_MOD] });
    }
    return out;
  }
  enemies() {
    const d = this.d, out = [];
    for (let i = 0; i < d.MAX_ENEMIES; i++) {
      const r = this.rec('st_enemies', i, d.ENEMY_SIZE);
      if (!r[0]) continue;
      const t = this.rec('act_types', r[0], d.ETYPE_SIZE);
      out.push({
        i, type: r[0], x: r[d.E_X], y: r[d.E_Y], hp: r[d.E_HP], strike: r[d.E_STRIKE], sx: r[d.E_SX], sy: r[d.E_SY],
        flags: r[d.E_FLAGS], ai: t[d.ET_AI], range: t[d.ET_RANGE],
        dist: Math.max(Math.abs(r[d.E_X] - this.px), Math.abs(r[d.E_Y] - this.py)),
        visible: (this.fov(r[d.E_X], r[d.E_Y]) & 1) !== 0,
      });
    }
    return out;
  }
}

class Bot {
  constructor(build, opts = {}) {
    this.build = build;
    this.o = Object.assign({ goal: 'win', alarmMax: 170 }, opts);
    this.keys = [];           // keys sent, one entry per frame
    this.skip = new Set();    // items given up on, by "depth/x/y"
    this.stuck = 0;
    this.last = '';
    this.explored = false;
    this.depth = 0;
    this.pending = [];
  }

  policy() {
    return session => {
      const v = new View(this.build, session.interp.mem);
      const k = session.frame === 0 ? '' : this.decide(v, session) || '';
      this.keys.push(k);
      return k;
    };
  }

  value(v, id, hp, slotted) {
    const d = v.d;
    if (!id || id > d.PART_COUNT) return 0;
    const r = v.part(id);
    const f = 0.35 + 0.65 * (hp / r[d.P_MAXHP]);
    let s = 0;
    if (r[0] === d.PK_WEAPON) {
      s = (r[d.P_W_DMIN] + r[d.P_W_DMAX]) * r[d.P_W_ACC] / 10 - r[d.P_W_ENERGY] * 6;
      s *= r[d.P_W_MELEE] ? 0.45 : 1;
    } else if (r[0] === d.PK_PROP) s = 260 - r[d.P_M_COST] + r[d.P_M_EVADE] + r[d.P_MAXHP];
    else if (r[0] === d.PK_POWER) s = r[d.P_E_REGEN] * 30 + r[d.P_E_CAP];
    else {
      const t = r[d.P_U_TYPE];
      s = t === d.UT_REPAIR ? 90 : t === d.UT_SHIELD ? 80 : t === d.UT_ARMOR ? 60 : t === d.UT_TARGET ? 50 : 20;
    }
    return s * f + (slotted ? 6 : 0);
  }

  // slot range of a part kind
  range(d, kind) {
    return { [d.PK_PROP]: [0, 2], [d.PK_POWER]: [2, 3], [d.PK_WEAPON]: [3, 6], [d.PK_UTIL]: [6, 8] }[kind] || [0, 0];
  }

  // best slot for a carried or floor part, or null when it is no improvement
  slotFor(v, id, hp) {
    if (!id || id > v.d.PART_COUNT) return null;
    const slots = v.slots();
    const [a, b] = this.range(v.d, v.part(id)[0]);
    let worst = null;
    for (let s = a; s < b; s++) {
      if (!slots[s].id) return { slot: s, free: true };
      const val = this.value(v, slots[s].id, slots[s].hp, true);
      if (!worst || val < worst.val) worst = { slot: s, val };
    }
    return this.value(v, id, hp) > worst.val ? worst : null;
  }

  // first step toward the nearest goal tile over known walkable tiles, null if none
  path(v, goal, avoid = () => false) {
    const d = v.d;
    const start = v.py * 64 + v.px;
    const from = new Map([[start, -1]]);
    const q = [start];
    const busy = new Set(v.enemies().filter(e => e.visible).map(e => e.y * 64 + e.x));
    for (let h = 0; h < q.length; h++) {
      const c = q[h], x = c & 63, y = c >> 6;
      if (c !== start && goal(x, y)) {
        let n = c;
        while (from.get(n) !== start) n = from.get(n);
        return [(n & 63) - v.px, (n >> 6) - v.py, h];
      }
      for (const [dx, dy] of DIRS) {
        const nx = x + dx, ny = y + dy, n = ny * 64 + nx;
        if (nx < 0 || ny < 0 || nx > 63 || ny > 23 || from.has(n)) continue;
        const k = v.kind(nx, ny);
        const ok = (k & 5) !== 0 && k !== d.T_CONDUIT;   // walkable (defs.ap invariant 1), not live conduit
        if (!ok || !v.fov(nx, ny) || busy.has(n) || avoid(nx, ny)) continue;
        from.set(n, c);
        q.push(n);
      }
    }
    return null;
  }

  step(p) { return p ? KEY[`${p[0]},${p[1]}`] : null; }

  decide(v, session) {
    const d = v.d;
    if (this.pending.length) return this.pending.shift();
    const extra = this.o.keys && this.o.keys(v, this, session);
    if (extra) return extra;
    const gs = v.get('st_game_state');
    if (gs === d.GAME_TITLE) return '\n';
    if (gs !== d.GAME_PLAY) { this.over = true; return ''; }
    const mode = v.get('st_mode');
    if (mode === d.MODE_DECK) return this.deck(v);
    if (mode !== d.MODE_MAP) return '\x1b';
    if (v.get('st_auto') !== 0) return '';
    if (v.get('st_depth') !== this.depth) { this.depth = v.get('st_depth'); this.explored = false; }
    const here = [v.px, v.py, v.get('st_turn'), v.get('st_time'), v.get('st_depth')].join();
    this.stuck = here === this.last ? this.stuck + 1 : 0;
    this.last = here;
    if (this.stuck > 12) return '.';
    return this.fight(v) || this.gear(v) || this.travel(v) || '.';
  }

  deck(v) { return this.o.deck ? this.o.deck(v) : '2'; }

  fight(v) {
    const d = v.d;
    const all = v.enemies();
    const foes = all.filter(e => e.visible && e.ai !== d.AI_WORKER);
    const kiln = foes.find(e => e.type === d.EN_KILN);
    if (this.o.goal === 'kiln' && v.get('st_depth') === d.GUARD_DEPTH && kiln) {
      if (!foes.some(e => e !== kiln)) return kiln.dist > 3 ? this.step(this.path(v, (x, y) => Math.max(Math.abs(x - kiln.x), Math.abs(y - kiln.y)) <= 3)) || '.' : '.';
    }
    const zone = foes.concat(all).find(e => e.strike && Math.max(Math.abs(e.sx - v.px), Math.abs(e.sy - v.py)) <= 1);
    if (zone && !(this.o.goal === 'kiln' && zone.type === d.EN_KILN)) {
      const p = this.path(v, (x, y) => Math.max(Math.abs(x - zone.sx), Math.abs(y - zone.sy)) > 1);
      if (p) return this.step(p);
    }
    const armed = foes.find(e => (e.flags & d.EF_ARMED) && e.dist <= 2);
    if (!foes.length) return null;
    const slots = v.slots();
    const energy = v.get('st_energy');
    const guns = slots.slice(3, 6).filter(s => s.id && !v.part(s.id)[d.P_W_MELEE]).map(s => v.part(s.id));
    const near = foes.reduce((a, b) => (b.dist < a.dist ? b : a));
    const cheapest = Math.min(...guns.map(g => g[d.P_W_ENERGY]));
    const reach = Math.max(0, ...guns.map(g => g[d.P_W_RANGE]));
    if (armed && energy < cheapest) {
      const p = this.path(v, (x, y) => Math.max(Math.abs(x - armed.x), Math.abs(y - armed.y)) > 3);
      if (p) return this.step(p);
    }
    if (guns.length && !v.get('st_vent') && energy >= cheapest && near.dist <= reach && this.stuck < 4) return 'F';
    if (near.dist === 1) return KEY[`${near.x - v.px},${near.y - v.py}`];
    if (near.range > 1 || !guns.length || near.dist > reach) {
      const p = this.path(v, (x, y) => Math.max(Math.abs(x - near.x), Math.abs(y - near.y)) <= 1);
      if (p && near.type !== d.EN_HATCH && near.type !== d.EN_KILN) return this.step(p);
    }
    return '.';
  }

  gear(v) {
    const d = v.d;
    const inv = v.inv();
    const floor = v.items().find(t => t.x === v.px && t.y === v.py);
    for (const c of inv) {
      const s = this.slotFor(v, c.id, c.hp);
      if (!s) continue;
      const [a, b] = this.range(d, v.part(c.id)[0]);
      if (!s.free && b - a > 1) this.pending.push(String(s.slot + 1));
      return 'e' + (c.i + 1);
    }
    const missing = v.get('st_core_max') - v.get('st_core_hp');
    for (const c of inv) {
      if (!c.id || (c.mod & d.MOD_CONTRACT)) continue;
      const tier = c.id > d.PART_COUNT ? 0 : v.part(c.id)[d.P_TIER];
      const max = c.id > d.PART_COUNT ? 1 : v.part(c.id)[d.P_MAXHP];
      const heal = 1 + Math.floor((2 + 4 * tier) * c.hp / max);
      if (missing >= heal || (missing > 0 && !inv.some(x => !x.id))) return 'R' + (c.i + 1);
    }
    if (floor && !this.skip.has(`${this.depth}/${floor.x}/${floor.y}`)) {
      if (inv.some(c => !c.id)) return 'g';
      const at = this.slotFor(v, floor.id, floor.hp);
      if (at) {
        const [a, b] = this.range(d, v.part(floor.id)[0]);
        if (!at.free && b - a > 1) this.pending.push(String(at.slot + 1));
        return 'e0';
      }
      this.skip.add(`${this.depth}/${floor.x}/${floor.y}`);
    }
    const slots = v.slots();
    const hurt = v.get('st_repair_turns') > 0 && slots.some(s => s.id && s.hp < v.part(s.id)[d.P_MAXHP] * 0.7);
    const tired = v.get('st_energy') < v.get('st_energy_max') * 0.75;
    if ((tired || (hurt && v.get('st_alarm') < 100)) && v.get('st_alarm') < d.ALARM_MAX - d.REST_WAVE_TURNS - 1 && this.stuck < 2) return 'z';
    return null;
  }

  travel(v) {
    const d = v.d;
    const depth = v.get('st_depth');
    const goal = this.o.goal;
    if (depth === 1 && v.get('st_hatch') > 0) {
      const sw = [];
      for (let i = 0; i < d.MAX_FIXTURES; i++) {
        const f = v.rec('st_fixtures', i, d.FIX_SIZE);
        if (f[2] === d.FX_SWITCH && f[3] > 0) sw.push(f);
      }
      if (goal !== 'warden') {
        if (sw.some(f => f[0] === v.px && f[1] === v.py)) return 'a';
        const p = this.path(v, (x, y) => sw.some(f => f[0] === x && f[1] === y));
        if (p) return this.step(p);
      } else {
        const w = v.enemies().find(e => e.type === d.EN_HATCH);
        const p = w && this.path(v, (x, y) => Math.max(Math.abs(x - w.x), Math.abs(y - w.y)) <= 6);
        if (p) return this.step(p);
      }
      if (!this.explored) { this.probe(v); return 'o'; }
      const w = v.enemies().find(e => e.type === d.EN_HATCH);
      const p = w && this.path(v, (x, y) => Math.max(Math.abs(x - w.x), Math.abs(y - w.y)) <= 5);
      return p ? this.step(p) : 'o';
    }
    const alarm = v.get('st_alarm');
    if (alarm < this.o.alarmMax) {
      const inv = v.inv();
      const want = v.items().filter(t => (v.fov(t.x, t.y) & 3) && t.id <= d.PART_COUNT && !this.skip.has(`${depth}/${t.x}/${t.y}`)
        && (inv.some(c => !c.id) || this.slotFor(v, t.id, t.hp)));
      const p = want.length && this.path(v, (x, y) => want.some(t => t.x === x && t.y === y));
      if (p) return this.step(p);
      if (!this.explored) { this.probe(v); return 'o'; }
    }
    if (v.px === v.get('st_stairs_x') && v.py === v.get('st_stairs_y')) return '<';
    if (v.fov(v.get('st_stairs_x'), v.get('st_stairs_y'))) {
      const p = this.path(v, (x, y) => x === v.get('st_stairs_x') && y === v.get('st_stairs_y'));
      if (p) return this.step(p);
    }
    return 'o';
  }

  // 'o' that starts no automatic walk means the floor is explored
  probe(v) {
    const head = this.last;
    if (this.probed === head) this.explored = true;
    this.probed = head;
  }
}

// key tokens (one string per frame) → the harness key-script form
const NAMES = { '\r': '<enter>', '\n': '<enter>', '\x1b': '<esc>', '<': '<lt>', ' ': '<space>', '*': '<star>', '_': '<us>', '#': '<hash>' };
function toScript(keys) {
  const tok = keys.map(k => (k === '' ? '_' : [...k].map(c => NAMES[c] || c).join('')));
  const out = [];
  for (let i = 0; i < tok.length;) {
    let n = 1;
    while (tok[i + n] === tok[i]) n++;
    out.push(n === 1 ? tok[i] : tok[i] === '_' ? `_${n}` : `${tok[i]}*${n}`);
    i += n;
  }
  return out.join(' ');
}

module.exports = { Bot, View, toScript };
